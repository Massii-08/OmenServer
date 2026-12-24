'use strict';
const { swallow } = require('../swallow');
const { openFurnaceSoon } = require('./openTable');
// `smelt` : fond `count`× `input` -> `output` dans un four proche (<=6 blocs). Combustible = bois
// (planches/buches) ou charbon, pris dans l'inventaire. Le four est posé par l'appelant
// (placeBlockNear 'furnace', table/four PORTABLE). On récolte la sortie au fur et à mesure et on
// re-charge du combustible si le four s'éteint avant la fin. Garde-fou de temps (maxMs).
const _sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const _n = (i) => (i ? i.count || 1 : 0);

// LE FOUR FIGÉ (24/12, carteB30/NethBot3 : 182 s debout devant un four où rien ne bougeait). Cause probable : un `close_window` parti
// d'un autre geste ferme le four côté serveur sans que le client l'apprenne, et nos clics ne changent plus que l'écran. En jeu, un
// four chargé s'allume dans la seconde, puis le serveur parle de sa flamme à chaque tick et un objet cuit en 10 s. Plus long que ça
// sans rien de neuf → on ferme et on rouvre, une fois.
const LIT_MS = 4000;                       // chargé, jamais allumé
const IDLE_MS = 13000;                     // allumé, puis plus rien
const REOPEN_MS = 300;

function _itemId(bot, name) {
  const d = bot.registry && bot.registry.itemsByName && bot.registry.itemsByName[name];
  return d ? d.id : null;
}
function _invCount(bot, name) {
  return ((bot.inventory && bot.inventory.items()) || []).filter((i) => i.name === name).reduce((s, i) => s + i.count, 0);
}
function _findFurnace(bot) {
  const d = bot.registry && bot.registry.blocksByName && bot.registry.blocksByName.furnace;
  return d ? bot.findBlock({ matching: [d.id], maxDistance: 6 }) : null;
}

/**
 * smelt(bot, { input, output, count, fuel, pollMs, maxMs }, token)
 *  input : nom de l'item à fondre (ex. 'raw_iron')
 *  output: nom attendu en sortie (info ; le four décide) (ex. 'iron_ingot')
 *  count : combien d'items fondre (borné par l'inventaire)
 *  fuel  : liste de noms de combustibles acceptés (ex. ['coal','charcoal','oak_planks',...])
 *  keep  : { nom: quantité } à ne pas brûler
 *  maxMs : plafond du poll (défaut : 10 s par objet, plus 30 s)
 * Retour : { ok:true, got } | { ok:false, got, reason, left, want }
 *  reason : window_closed (fenêtre fermée par autre chose), stalled (figé, même rouvert), cancelled, timeout, no_fuel_left,
 *           put_failed, take_failed ; `left` = objets restés DANS le four (0 = tout est revenu en poche).
 */
async function smelt(bot, { input, output, count = 1, fuel = [], keep = {}, pollMs = 1000, maxMs = null, now = Date.now, sleep = _sleep } = {}, token = null) {
  const inId = _itemId(bot, input);
  if (inId == null) return { ok: false, reason: 'unknown_item' };
  const fblock = _findFurnace(bot);
  if (!fblock) return { ok: false, reason: 'no_furnace' };
  const have = _invCount(bot, input);
  if (have < 1) return { ok: false, reason: 'no_input' };
  // PRÉ-CHECK DÉFICIT DE COMBUSTIBLE (lever vérifié, AltoClef SmeltInFurnaceTask.fuelNeeded) :
  // `fuelUnits` = SOURCE UNIQUE du combustible-équivalent dispo (coal=8, planches/bûches=1.5, …).
  // On ne charge JAMAIS plus d'input qu'on ne peut fondre. Fonte PARTIELLE assumée (want borné)
  // plutôt qu'abort dur : ce qui est fondu est banké.
  // `keep` : quantités à ne jamais brûler, par nom (une pioche et une table à refaire, cf. furnaceJob.fuelKeep).
  // LA FENÊTRE OUVERTE FAIT FOI (23/12, carteC13/NethBot1) : tant que le four est ouvert, `bot.inventory` ne bouge plus. La
  // seule planche, déjà brûlée, était reproposée chaque seconde (121 fois, 2 min devant un four éteint).
  let furnace = null;
  const bad = new Set();                                         // sortes refusées une fois : plus proposées dans cette fonte
  const pocket = () => (furnace && typeof furnace.items === 'function' ? furnace.items() : (bot.inventory && bot.inventory.items())) || [];
  const spare = () => spareItems(pocket(), keep).filter((i) => !bad.has(i.name));
  if (fuelUnits(spare(), fuel) < 1) return { ok: false, reason: 'no_fuel' };   // 0 combustible utile
  // Combustible choisi par PRIORITÉ de la liste `fuel` (ordonnée coal→charcoal→planks→logs par
  // l'appelant), pas par ordre d'inventaire → le charbon est brûlé AVANT le bois (§0-bis anti-churn
  // bois : le bois reste dispo pour les outils/bâtons, le charbon miné en descendant fait la fonte).
  const pickFuel = () => pickFuelByPriority(spare(), fuel);

  try { furnace = await openFurnaceSoon(bot, fblock); }
  catch (e) { swallow('smelt:open', e); return { ok: false, reason: 'open_failed' }; }

  // FENÊTRE FERMÉE PAR AUTRE CHOSE (22/12) : un autre geste, un TP, un coup ou plus de 8 blocs ferment le
  // four côté serveur. `furnace.slots` garde alors ses dernières valeurs : la boucle lisait des cases
  // périmées jusqu'au délai (3 min), puis l'appelant cassait le four avec le fer dedans.
  let closed = false;
  let tracked = false;
  let heardAt = -Infinity;                       // dernière nouvelle de la flamme : le serveur parle, donc cette fenêtre vit
  let quietAt = 0, seen = null, lit = false;     // depuis quand rien ne bouge, ce qu'on voyait, la flamme a-t-elle pris
  const watch = () => {
    const w = furnace;
    closed = false; lit = false; seen = null; heardAt = -Infinity;
    if (typeof w.once === 'function') w.once('close', () => { if (w === furnace) closed = true; });
    if (typeof w.on === 'function') w.on('update', () => { heardAt = now(); });
    tracked = bot.currentWindow != null && bot.currentWindow === w;
  };
  watch();
  const isClosed = () => closed || (tracked && bot.currentWindow !== furnace);
  const inItem = () => (furnace.inputItem && furnace.inputItem()) || null;
  const outItem = () => (furnace.outputItem && furnace.outputItem()) || null;
  const fuelSlot = () => (furnace.fuelItem && furnace.fuelItem()) || null;
  const fuelIn = () => (fuelSlot() ? burnValue(fuelSlot().name) * _n(fuelSlot()) : 0);   // objets que cette case peut fondre
  const held = (name) => pocket().reduce((s, i) => s + (i && i.name === name ? i.count : 0), 0);

  let loaded = fuelIn();                                         // un four retrouvé peut avoir son combustible : il compte
  const inPocket = held(input);
  const ingots0 = held(output);
  const want = Math.min(count, inPocket, Math.floor(fuelUnits(spare(), fuel) + loaded));   // ce qu'on peut VRAIMENT fondre
  if (want < 1) {
    try { furnace.close && furnace.close(); } catch (e) { swallow('smelt:close', e); }
    return { ok: false, reason: inPocket < 1 ? 'no_input' : 'no_fuel' };
  }
  const limit = maxMs != null ? maxMs : want * 10000 + 30000;

  let got = 0;
  let reason = null;
  let putErr = false;
  let takeErrs = 0;
  let burnEnd = 0;                         // fin estimée de la flamme, d'après ce qu'on a chargé
  let dry = 0;                             // relevés consécutifs « à sec »
  let stalls = 0;                          // fois où le four a été trouvé figé
  let left = 0;
  /** Charge la prochaine sorte, DOSÉE pour `need` objets (23/10 : un charbon par objet gâchait 28 fontes). Refusée → la suivante. */
  const feed = async (need) => {
    for (let f = pickFuel(); f && !isClosed(); f = pickFuel()) {
      const per = burnValue(f.name) || 1;
      const qty = Math.max(1, Math.min(f.count, Math.ceil(need / per)));
      try {
        await furnace.putFuel(_itemId(bot, f.name), null, qty);
        loaded += qty * per;
        burnEnd = Math.max(burnEnd, now()) + qty * per * 10000;
        seen = null;                                             // ce mouvement est le nôtre, pas celui du four
        return true;
      } catch (e) { swallow('smelt:put_fuel', e); bad.add(f.name); }
    }
    return false;
  };
  const fuelUp = async () => { if (loaded < want && !fuelSlot()) await feed(want - loaded); };
  const load = async (n) => {
    // Un four RETROUVÉ peut contenir autre chose : ses cases occupées refuseraient notre chargement.
    const out0 = outItem();
    if (out0 && out0.name && output && out0.name !== output) { try { await furnace.takeOutput(); } catch (e) { swallow('smelt:foreign_output', e); } }
    const in0 = inItem();
    if (in0 && in0.name && in0.name !== input && furnace.takeInput) { try { await furnace.takeInput(); } catch (e) { swallow('smelt:foreign_input', e); } }
    if (n > 0) { try { await furnace.putInput(inId, null, n); } catch (e) { putErr = true; swallow('smelt:put_input', e); } }
    await fuelUp();
  };
  // `furnace.fuel` = flamme restante, de 0 à 1 (null = pas reçue). Sans le total (mineflayer le manque en ouvrant un four déjà
  // allumé), il reste à 0 même en feu : on se fie alors au serveur qui en parle à chaque tick, et à ce qu'on a chargé.
  const burning = () => (furnace.fuel != null && furnace.totalFuel !== null ? Number(furnace.fuel) > 0
    : now() < burnEnd || now() - heardAt < 2000);
  /** Plus rien ne bouge ? 4 s tant que la flamme n'a jamais pris (le combustible chargé est toujours là), 13 s ensuite. */
  const frozen = (out) => {
    const cells = [_n(inItem()), _n(out), _n(fuelSlot())].join();
    const bars = [furnace.progress, furnace.fuel].join();
    if (Number(furnace.fuel) > 0 || Number(furnace.progress) > 0 || (seen && seen.cells !== cells)) lit = true;
    if (!seen || seen.cells !== cells || seen.bars !== bars) { seen = { cells, bars }; quietAt = now(); }
    return now() - Math.max(quietAt, heardAt) >= (lit || !fuelSlot() ? IDLE_MS : LIT_MS);
  };
  /** Fermer puis rouvrir : le serveur renvoie les vraies cases et la vraie poche, on recharge ce qui manque. null = pas rouvert. */
  const reopen = async () => {
    try { furnace.close && furnace.close(); } catch (e) { swallow('smelt:close', e); }
    closed = true;
    await sleep(REOPEN_MS);
    try { furnace = await openFurnaceSoon(bot, fblock); } catch (e) { swallow('smelt:reopen', e); return null; }
    watch();
    const real = { in: _n(inItem()), out: _n(outItem()), fuel: _n(fuelSlot()), pocket: held(input) };
    got = Math.max(0, held(output) - ingots0);                   // ce qu'on croyait pris peut n'avoir jamais bougé
    loaded = got + real.out + fuelIn();
    burnEnd = 0; dry = 0;
    if (!(token && token.cancelled)) await load(Math.min(want - got - real.out - real.in, real.pocket));
    return real;
  };
  try {
    await load(want);

    const started = now();
    while (got < want) {
      if (isClosed()) { reason = 'window_closed'; break; }
      if (token && token.cancelled) { reason = 'cancelled'; break; }
      if (now() - started > limit) { reason = 'timeout'; break; }
      const hasInput = !!inItem();
      const out = outItem();
      if (out && out.count >= 1) {
        // takeOutput() retire la PILE ENTIÈRE. L'ancien `got += 1` sous-comptait donc massivement
        // (7 lingots pris en 2 prises = got 2) → `got >= want` faux → une fonte RÉUSSIE était
        // rapportée en échec, et le planner rebouclait sur un but déjà atteint. Vécu live
        // world_ax4 25/07 : 3× `opportunistic_smelt ok:false` alors que les bots avaient 1 et
        // 6 lingots en poche. On compte ce qui est réellement pris.
        try {
          const taken = await furnace.takeOutput();
          got += (taken && taken.count) ? taken.count : out.count;
          takeErrs = 0;
          continue;                                      // re-check tout de suite (peut-être plusieurs prêts)
        } catch (e) {
          swallow('smelt:take_output', e);
          if (isClosed()) continue;                      // dit window_closed au tour suivant
          if (++takeErrs >= 3) { reason = 'take_failed'; break; }   // poche pleine : inutile d'insister
          await sleep(pollMs);
          continue;
        }
      }
      // re-charge du combustible si le four est à sec mais qu'il reste de l'input à fondre. Une case vide
      // n'est PAS une panne sèche (22/12) : le combustible quitte sa case dès qu'il s'allume — le dernier
      // charbon faisait abandonner la fonte aussitôt, et un charbon de trop partait à chaque allumage.
      // Deux relevés à sec avant d'agir.
      // Deux sortes à la suite (une planche puis des bâtons) : la suivante entre dès que la case est libre, flamme encore allumée.
      if (hasInput) await fuelUp();
      dry = (!fuelSlot() && hasInput && !burning()) ? dry + 1 : 0;
      if (dry >= 2) {
        if (!(await feed((inItem() || {}).count || 1))) { reason = isClosed() ? 'window_closed' : 'no_fuel_left'; break; }
        dry = 0;
      }
      if (!hasInput) { reason = putErr ? 'put_failed' : null; break; }   // plus rien à fondre ni à récupérer
      if (frozen(out)) {
        const e = { type: 'smelt_stall', n: ++stalls, in: _n(inItem()), out: _n(out), fuel: _n(fuelSlot()),
          progress: furnace.progress, flame: furnace.fuel, pocket: held(input) };
        const real = stalls > 1 ? null : await reopen();
        if (typeof bot._emit === 'function') bot._emit(Object.assign(e, { real }));   // ce que montrait l'écran, puis ce que dit le serveur
        if (!real) { reason = token && token.cancelled ? 'cancelled' : 'stalled'; break; }
        continue;
      }
      await sleep(pollMs);
    }
  } finally {
    // RIEN NE RESTE DANS LE FOUR : tant que la fenêtre est ouverte, on reprend sortie, entrée, combustible
    // (l'appelant casse le four juste après). Fenêtre fermée : on dit combien y est resté.
    if (isClosed()) left = Math.max(0, want - got);
    else {
      const take = async (item, fn, ctx) => {
        if (!item || typeof fn !== 'function') return 0;
        try { await fn.call(furnace); return 0; } catch (e) { swallow('smelt:' + ctx, e); return item.count || 1; }
      };
      if (got < want) {
        const o = outItem();
        const stuck = await take(o, furnace.takeOutput, 'final_output');
        if (o && !stuck) got += o.count || 0;
        left = stuck + await take(inItem(), furnace.takeInput, 'final_input');
      }
      await take(fuelSlot(), furnace.takeFuel, 'final_fuel');
      try { furnace.close && furnace.close(); } catch (e) { swallow('smelt:close', e); }
    }
  }
  if (got >= want) return { ok: true, got };
  const r = { ok: false, got, left, want };
  if (reason) r.reason = reason;
  return r;
}

// PUR : choisit le 1er item d'inventaire présent en suivant l'ORDRE de priorité `fuel`
// (coal→charcoal→planks→logs) au lieu de l'ordre d'inventaire. §0-bis : brûle le charbon avant le bois.
function pickFuelByPriority(items, fuel) {
  const list = items || [];
  for (const name of (fuel || [])) {
    const it = list.find((i) => i && i.name === name);
    if (it) return it;
  }
  return null;
}

/** PUR — la poche moins ce qu'il faut garder : [{name, count}], chaque pile réduite de son dû. */
function spareItems(items, keep) {
  const due = Object.assign({}, keep || {});
  const out = [];
  for (const i of items || []) {
    if (!i) continue;
    const held = Math.min(due[i.name] || 0, i.count || 0);
    if (held > 0) due[i.name] -= held;
    if ((i.count || 0) - held > 0) out.push({ name: i.name, count: i.count - held });
  }
  return out;
}

// Combustible-équivalent (nb d'items qu'UN exemplaire fond) — mécaniques MC standard (wiki Smelting).
// Le bois (toutes essences : planks/log/wood/stem/hyphae) = 1.5 ; charbon/charcoal = 8 ; etc.
const FUEL_BURN = {
  coal: 8, charcoal: 8, coal_block: 80, dried_kelp_block: 20, blaze_rod: 12,
  lava_bucket: 100, stick: 0.5, bamboo: 0.25,
};
function burnValue(name) {
  if (name == null) return 0;
  if (Object.prototype.hasOwnProperty.call(FUEL_BURN, name)) return FUEL_BURN[name];
  if (/^wooden_(pickaxe|sword|axe|shovel|hoe)$/.test(name)) return 1;
  if (/_(planks|log|wood|stem|hyphae)$/.test(name)) return 1.5;   // toutes essences de bois
  return 0;                                                       // pas un combustible connu
}
// PUR : total du combustible-équivalent DISPO parmi les items acceptés (`fuel` = liste de noms
// autorisés). Sert de plafond au nombre d'items fondables (SOURCE UNIQUE, réutilisable par goals/gear).
function fuelUnits(items, fuel) {
  const allowed = new Set(fuel || []);
  return ((items || []).reduce(
    (s, it) => s + (it && allowed.has(it.name) ? burnValue(it.name) * (it.count || 0) : 0), 0));
}

// BÛCHES → PLANCHES AVANT DE BRÛLER (analyse jeu humain, 26/07).
// Une bûche brûlée telle quelle fond 1,5 objet ; convertie en 4 planches, elle en fond 6.
// Brûler la bûche brute gaspille donc 75 % du bois — et le manque de combustible est exactement
// ce qui bloquait la fonte (4 fontes réussies sur tout un run de 6 h 36). On ne convertit QUE
// si charbon + planches ne couvrent pas la fonte : le charbon reste prioritaire (le bois sert aussi à
// crafter). `opts.ignoreCoal` : le charbon est gardé pour les torches (furnaceJob.fuelPrepPlan).
const PLANKS_PER_LOG = 4;

/**
 * PUR — faut-il convertir des bûches en planches avant d'allumer le four ?
 * @param {Array<{name,count}>} items inventaire
 * @param {number} wantSmelts nombre d'objets qu'on veut fondre
 * @returns {{convert:boolean, name?:string, logs?:number}}
 */
function logsToConvert(items, wantSmelts = 1, opts = {}) {
  const list = items || [];
  const counts = {};
  for (const it of list) if (it && it.name) counts[it.name] = (counts[it.name] || 0) + (it.count || 0);
  const coalUnits = opts.ignoreCoal ? 0 : ((counts.coal || 0) + (counts.charcoal || 0)) * 8;
  const planks = Object.keys(counts).filter((n) => n.endsWith('_planks'))
    .reduce((s, n) => s + counts[n], 0);
  if (coalUnits + planks * 1.5 >= wantSmelts) return { convert: false };     // les planches suffisent déjà
  const logName = Object.keys(counts).find((n) => n.endsWith('_log') && !n.startsWith('stripped_') && counts[n] > 0);
  if (!logName) return { convert: false };
  const manquant = wantSmelts - coalUnits - planks * 1.5;
  const logs = Math.min(counts[logName], Math.max(1, Math.ceil(manquant / (PLANKS_PER_LOG * 1.5))));
  return { convert: true, name: logName, logs };
}

module.exports = { smelt, spareItems, pickFuelByPriority, fuelUnits, burnValue, logsToConvert, PLANKS_PER_LOG };
