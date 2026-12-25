'use strict';
// DEEP DARK ET WARDEN (24 et 25/12). Douze morts en quatre parties, relevées dans les journaux ET dans les mondes : les coordonnées d'ici sont les vraies.
// La règle du 25/12 : on évite le crieur, à moins de 16 blocs, et le lieu où un warden vient de se montrer. Le biome, lui, n'interdit rien.
const test = require('node:test');
const assert = require('node:assert');
const { Vec3 } = require('vec3');
const dd = require('./deepDark');

const registry = require('prismarine-registry')('1.21.4');
const Chunk = require('prismarine-chunk')(registry);
const World = require('prismarine-world')(registry);
const state = (n) => registry.blocksByName[n].defaultState;
const DARK = registry.biomesByName.deep_dark.id;
const PLAINS = registry.biomesByName.plains.id;

const MIN = 60 * 1000;

/** Un vrai monde : de la deepslate partout sous 0, tous les biomes en plaine, puis ce que l'essai y met. `reads` compte les tronçons demandés. */
function makeWorld({ x0 = -2, x1 = 2, z0 = -2, z1 = 2 } = {}) {
  const world = new World(null).sync;
  for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
    const c = new Chunk({ minY: -64, worldHeight: 384 });
    const at = new Vec3(0, 0, 0);
    for (let y = -64; y < 0; y += 16) { for (let i = 0; i < 4096; i++) { at.x = i & 15; at.y = y + (i >> 8); at.z = (i >> 4) & 15; c.setBlockStateId(at, state('deepslate')); } }
    for (let y = -64; y < 320; y += 4) for (let x = 0; x < 16; x += 4) for (let z = 0; z < 16; z += 4) { at.x = x; at.y = y; at.z = z; c.setBiome(at, PLAINS); }
    world.setColumn(cx, cz, c);
  }
  const w = {
    world, reads: 0,
    put(x, y, z, name) { world.getColumn(x >> 4, z >> 4).setBlockStateId(new Vec3(x & 15, y, z & 15), state(name)); },
    dark(x, y, z) { world.getColumn(x >> 4, z >> 4).setBiome(new Vec3(x & 15, y, z & 15), DARK); },
    unload(cx, cz) { world.unloadColumn(cx, cz); },
  };
  return w;
}
function makeBot(w, at = [0, -50, 0], over = {}) {
  return Object.assign({
    registry, game: { minY: -64, height: 384, dimension: 'overworld' }, entities: {}, entity: { position: new Vec3(...at) }, _mcaSeed: '7',
    world: { getColumn: (x, z) => { w.reads++; return w.world.getColumn(x, z); } },
    blockAt: (p) => w.world.getBlock(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))),
  }, over);
}

test('le warden se reconnaît à son nom, le plus proche d\'abord ; un coup, un cri ou l\'obscurité sont ses signes', () => {
  const at = new Vec3(231.5, -40, -24.5);
  // siteD15/NethBot2, 32,91 : deux wardens chargés, enregistrés par le serveur à ces places.
  const a = { id: 1, name: 'warden', position: new Vec3(238.6, -42, -22.5) }, b = { id: 2, name: 'warden', position: new Vec3(258.4, -10, -22.2) };
  const n = dd.nearestWarden({ 9: { id: 9, name: 'zombie', position: at }, 2: b, 1: a, 3: null, 4: { id: 4, name: 'warden' } }, at);
  assert.strictEqual(n.e, a);
  assert.ok(n.dist > 7 && n.dist < 8, String(n.dist));
  assert.strictEqual(dd.nearestWarden({ 1: Object.assign({}, a, { isValid: false }) }, at), null, 'parti');
  assert.strictEqual(dd.nearestWarden({}, at), null);
  assert.strictEqual(dd.nearestWarden(null, at), null);
  assert.ok(dd.isBoom('sonic_boom', '') && dd.isBoom('sonic_boom', 'warden') && dd.isBoom('mob_attack', 'warden'));
  assert.ok(!dd.isBoom('mob_attack', 'zombie') && !dd.isBoom('fall', '') && !dd.isBoom(undefined, undefined));
});

test('l\'effet Darkness porte le numéro 32 dans le registre 1.21.4, pas 33', () => {
  assert.strictEqual(dd.darknessId(registry), 32);
  assert.ok(dd.isDarkness(registry, { id: 32, amplifier: 0, duration: 260 }));
  assert.ok(!dd.isDarkness(registry, { id: 14 }), 'cécité');
  assert.ok(!dd.isDarkness(registry, { id: 16 }), 'faim : la chair de zombie');
  assert.ok(!dd.isDarkness(registry, null));
  assert.ok(dd.isDarkness({}, { id: 32 }), 'registre muet : le numéro du jeu');
});

test('partir ou rester : dès 32 blocs on part, plus loin il n\'entend ni ne touche personne ; un coup ou l\'obscurité font toujours partir', () => {
  const act = dd.wardenAct;
  assert.strictEqual(act({ by: 'mob', dist: 40 }), 'stay', 'il entend à 16 blocs, crie à 20 ; un repli coûte 85 s');
  assert.strictEqual(act({ by: 'mob', dist: 32.1 }), 'stay');
  assert.strictEqual(act({ by: 'mob', dist: 32 }), 'home');
  assert.strictEqual(act({ by: 'mob', dist: 7 }), 'home');
  // Le serveur envoie ses entités sans regarder la hauteur : le warden d'un équipier à -50 est « chargé » pour celui qui forge à la surface.
  assert.strictEqual(act({ by: 'mob', dist: 150 }), 'stay');
  assert.strictEqual(act({ by: 'hit', dist: 150 }), 'home', 'touché : la distance ment');
  assert.strictEqual(act({ by: 'hit' }), 'home');
  assert.strictEqual(act({ by: 'darkness' }), 'home');
  assert.strictEqual(act({ by: 'darkness', dist: 60 }), 'home', 'un crieur est à moins de 40 blocs, quel que soit le warden chargé');
  assert.strictEqual(act({ by: 'mob', dist: 30, atHome: true }), 'stay', 'déjà à la maison');
  assert.strictEqual(act({ by: 'darkness', atHome: true }), 'stay');
  assert.strictEqual(act({ by: 'mob', dist: 12, atHome: true }), 'walk', 'il est à la maison : /home n\'y changerait rien');
  assert.strictEqual(act({ by: 'hit', dist: 12, atHome: true }), 'walk');
});

test('une zone : 32 blocs à plat et 24 de haut pendant quatre minutes, 16 ensuite ; un nouveau signe la réchauffe, et elle ne vaut que dans son monde', () => {
  let t = 1000;
  const k = dd.createDeepDark({ now: () => t });
  const w = 'overworld@7', at = (x, y = -39) => !!k.zoneAt({ x, y, z: 4 }, w);
  assert.strictEqual(k.note({ x: -100, y: -39, z: 4 }, w), true);
  assert.deepStrictEqual([at(-70), at(-68), at(-67)], [true, true, false], 'à 30, 32 et 33 blocs');
  assert.deepStrictEqual([at(-100, -15), at(-100, -14)], [true, false], '24 et 25 plus haut : une galerie de fer reste permise');
  assert.ok(!k.zoneAt({ x: -100, y: -39, z: 4 }, 'overworld@8'), 'un autre monde');
  assert.ok(!k.zoneAt({ x: -100, y: -39, z: 4 }, 'the_nether@7'));
  t = 1000 + 239 * 1000;
  assert.deepStrictEqual([at(-70), at(-85)], [true, true], '3 min 59 : à 30 blocs et à 15');
  t = 1000 + 241 * 1000;
  assert.deepStrictEqual([at(-70), at(-85), at(-84), at(-83)], [false, true, true, false], '4 min 01 : à 30, 15, 16 et 17 blocs');
  assert.deepStrictEqual([at(-100, -24), at(-100, -23), at(-100, -22)], [true, true, false], 'le diamant qu\'il visait, 16 et 17 plus haut');
  t += 10 * 24 * 60 * MIN;
  assert.ok(at(-85), 'dix jours après');
  assert.strictEqual(k.note({ x: -95, y: -42, z: 9 }, w), true, 'un signe au même endroit');
  assert.strictEqual(k.zones().length, 1, 'la même zone');
  assert.ok(at(-70), 'elle repart à chaud');
  assert.strictEqual(k.note({ x: -100, y: -39, z: 4 }, w, t - 9 * MIN), false, 'un signe plus ancien ne la refroidit pas');
  assert.ok(at(-70));
  assert.strictEqual(k.note({ x: NaN, y: 0, z: 0 }, w), false);
  assert.strictEqual(k.note(null, w), false);
});

test('les zones se partagent avec leur heure : la plus récente gagne, sans heure elle est froide', () => {
  let t = 10 * MIN;
  const k = dd.createDeepDark({ now: () => t }), w = 'overworld@7', at = (x) => !!k.zoneAt({ x, y: -40, z: 0 }, w);
  const got = k.addZones([{ x: 500, y: -40, z: 0, w, at: 7 * MIN }, { x: 503, y: -40, z: 0, w, at: 5 * MIN }, { x: 'a' }, null, { x: 1, y: 2, z: 3 }]);
  assert.deepStrictEqual(got.map((z) => [z.x, z.at]), [[500, 7 * MIN]], 'ni doublon, ni zone sans monde');
  assert.deepStrictEqual(k.zones(), [{ x: 500, y: -40, z: 0, w, at: 7 * MIN }], 'l\'heure part au mémo et aux équipiers');
  assert.ok(at(530), 'vue il y a trois minutes');
  assert.deepStrictEqual(k.addZones(JSON.parse(JSON.stringify(k.zones()))), [], 'le mémo relu n\'apprend rien');
  t = 12 * MIN;
  assert.ok(!at(530), 'cinq minutes : froide à son heure, pas à celle du partage');
  assert.strictEqual(k.addZones([{ x: 500, y: -40, z: 0, w, at: 11 * MIN }]).length, 1, 'un équipier l\'y a revu');
  assert.ok(at(530));
  assert.deepStrictEqual(k.addZones([{ x: 500, y: -40, z: 0, w }, { x: 500, y: -40, z: 0, w, at: 8 * MIN }]), []);
  assert.ok(at(530), 'ni une heure absente ni une plus vieille ne la refroidissent');
  assert.strictEqual(k.addZones([{ x: 900, y: -40, z: 0, w }]).length, 1, 'ancien mémo');
  assert.deepStrictEqual([at(915), at(930)], [true, false]);
  assert.deepStrictEqual(k.addZones(undefined), []);
});

test('le compte des zones est borné : l\'autre monde part le premier, puis la plus anciennement signalée', () => {
  let t = 1000;
  const k = dd.createDeepDark({ now: () => ++t }), w = 'overworld@7';
  k.note({ x: 1000, y: -40, z: 0 }, w);
  k.note({ x: 0, y: -40, z: 0 }, 'overworld@old');
  for (let i = 1; i < dd.MAX_ZONES; i++) k.note({ x: 1000 + i * 100, y: -40, z: 0 }, w);
  assert.strictEqual(k.zones().length, dd.MAX_ZONES);
  assert.ok(!k.zones().some((z) => z.w === 'overworld@old'));
  k.note({ x: 1000, y: -40, z: 0 }, w);                              // la première, de nouveau
  k.note({ x: 9000, y: -40, z: 0 }, w);
  assert.strictEqual(k.zones().length, dd.MAX_ZONES);
  assert.deepStrictEqual([1000, 1100, 9000].map((x) => !!k.zoneAt({ x, y: -40, z: 0 }, w)), [true, false, true]);
  // Une vieille zone redite par un équipier n'en chasse pas une plus récente, et ne revient pas en boucle à chaque battement.
  const had = k.zones();
  assert.deepStrictEqual(k.addZones([{ x: 5000, y: -40, z: 0, w, at: 5 }]), []);
  assert.deepStrictEqual(k.zones(), had);
});

test('le monde : dimension et graine du serveur ; sans graine, la clé du monde', () => {
  assert.strictEqual(dd.worldOf({ game: { dimension: 'overworld' }, _mcaSeed: '7' }), dd.worldOf({ game: { dimension: 'minecraft:overworld' }, _mcaSeed: '7' }));
  assert.notStrictEqual(dd.worldOf({ game: { dimension: 'overworld' }, _mcaSeed: '7' }), dd.worldOf({ game: { dimension: 'overworld' }, _mcaSeed: '8' }));
  assert.notStrictEqual(dd.worldOf({ game: { dimension: 'overworld' }, _mcaSeed: '7' }), dd.worldOf({ game: { dimension: 'the_nether' }, _mcaSeed: '7' }));
  assert.strictEqual(typeof dd.worldOf({}), 'string');
});

test('vrai tronçon : à moins de seize blocs d\'un crieur, non ; en plein biome deep dark, sur le sculk même, oui', () => {
  // Carte habituelle, 544 diamants ramassés : 44 % dans le biome, 12 % à moins de 16 blocs d'un crieur (25/12).
  const w = makeWorld();
  for (let x = -32; x < 32; x += 4) for (let z = -32; z < 32; z += 4) for (let y = -64; y < -16; y += 4) w.dark(x, y, z);
  ['sculk', 'sculk_vein', 'sculk_catalyst', 'sculk_sensor'].forEach((n, i) => w.put(3 + i, -42, 3, n));
  w.put(-20, -40, 0, 'sculk_shrieker');
  const bot = makeBot(w), k = dd.createDeepDark();
  assert.strictEqual(k.why(bot, { x: 9.5, y: -42.2, z: 11 }), null, 'le biome');
  assert.strictEqual(k.why(bot, { x: 4, y: -41, z: 3 }), null, 'le sculk');
  assert.strictEqual(k.why(bot, { x: -5, y: -38, z: 5 }), 'shrieker', '15,9 blocs');
  assert.strictEqual(k.why(bot, { x: -4, y: -40, z: 0 }), null, '16 blocs');
  assert.strictEqual(k.why(bot, { x: -20, y: -25, z: 0 }), 'shrieker', 'quinze blocs au-dessus, dans une autre section');
  assert.strictEqual(k.why(bot, { x: -20, y: -24, z: 0 }), null);
  assert.strictEqual(k.why(bot, { x: 0, y: 70, z: 0 }), null, 'la surface');
  assert.strictEqual(k.avoid(bot, { x: -9, y: -42, z: 9 }), true);
  assert.strictEqual(k.avoid(bot, { x: 12, y: -42, z: 8 }), false);
  assert.strictEqual(k.why(bot, null), null);
  assert.strictEqual(k.why(bot, { x: NaN, y: 0, z: 0 }), null);
});

test('les vraies cibles : à 8 et 14 blocs d\'un crieur, refusées ; plus loin, permises tant qu\'aucun warden ne s\'y est montré', () => {
  // Monde vivant de siteD15 (graine 424242) : les diamants visés, tous dans le biome.
  const w = makeWorld({ x0: 12, x1: 17, z0: -4, z1: 1 });
  for (const [x, y, z] of [[245, -12, -11], [253, -46, -23], [241, -42, -40], [243, -40, -45]]) w.put(x, y, z, 'sculk_shrieker');
  const targets = [[239, -7, -13], [244, -45, -12], [252, -27, -23], [231, -41, -26], [214, -6, -16]];
  for (const [x, y, z] of targets) w.dark(x, y, z);
  const bot = makeBot(w, [238, -8, -11]);
  let t = 0;
  const k = dd.createDeepDark({ now: () => t });
  const why = () => targets.map(([x, y, z]) => k.why(bot, { x, y, z }));
  assert.deepStrictEqual(why(), ['shrieker', 'shrieker', null, null, null], 'à 8, 14, 19, 17 et 32 blocs du plus proche');
  k.note({ x: 238.6, y: -40, z: -22.5 }, dd.worldOf(bot));                          // 32,91 : il est là
  assert.deepStrictEqual(why(), ['shrieker', 'zone', 'zone', 'zone', null]);
  t += 5 * MIN;
  assert.deepStrictEqual(why(), ['shrieker', 'zone', 'zone', 'zone', null], 'froide, elle garde ceux d\'à côté : 11, 13 et 9 blocs');
  // site7 : (-100,-24,3) est à 17,6 blocs du crieur (-93,-39,-3). C'est le chemin qui traversait la cité ; après la mort, la zone la ferme, même froide.
  const v = makeWorld({ x0: -8, x1: -4, z0: -2, z1: 2 });
  v.put(-93, -39, -3, 'sculk_shrieker');
  const b7 = makeBot(v, [-90, -46, 4]);
  assert.strictEqual(k.why(b7, { x: -100, y: -24, z: 3 }), null);
  k.note({ x: -100, y: -39, z: 4 }, dd.worldOf(b7));
  t += 60 * MIN;
  assert.strictEqual(k.why(b7, { x: -100, y: -24, z: 3 }), 'zone');
});

test('un contrôle ne relit rien : une section est lue une fois, gardée après son départ, et une absente est redemandée deux secondes plus tard', () => {
  let t = 0;
  const w = makeWorld();
  w.put(0, -48, 0, 'sculk_shrieker');
  const bot = makeBot(w), k = dd.createDeepDark({ now: () => t });
  assert.ok(k.avoid(bot, { x: 9, y: -42, z: 9 }));
  assert.ok(!k.avoid(bot, { x: 15, y: -42, z: 15 }));
  const first = w.reads;
  for (let i = 0; i < 4096; i++) k.avoid(bot, { x: i & 15, y: -48 + (i >> 8), z: (i >> 4) & 15 });
  assert.strictEqual(w.reads, first, 'quatre mille contrôles dans la section, aucune lecture');
  w.unload(0, 0);
  t += 60000;
  assert.ok(k.avoid(bot, { x: 9, y: -42, z: 9 }), 'le crieur vu reste su');
  // Un tronçon pas encore reçu : pas d'interdiction, puis on regarde de nouveau.
  const late = { x: 50, y: -42, z: 9 };
  assert.ok(!k.avoid(bot, late));
  const c = new Chunk({ minY: -64, worldHeight: 384 });
  c.setBlockStateId(new Vec3(2, -42, 9), state('sculk_shrieker'));
  w.world.setColumn(3, 0, c);
  assert.ok(!k.avoid(bot, late), 'dans la même seconde, on ne redemande pas');
  t += 2500;
  assert.ok(k.avoid(bot, late));
  // Un voisin arrivé après coup : le crieur est dans la section d'à côté.
  const edge = { x: 45, y: -42, z: 9 };
  t += 2500;
  assert.strictEqual(k.why(bot, edge), 'shrieker');
});

test('un changement de monde vide tout, et le Nether n\'a pas de deep dark', () => {
  const w = makeWorld();
  w.put(8, -44, 8, 'sculk_shrieker');
  const bot = makeBot(w), k = dd.createDeepDark();
  assert.ok(k.avoid(bot, { x: 9, y: -42, z: 9 }));
  bot.game.dimension = 'the_nether';
  const n = w.reads;
  assert.ok(!k.avoid(bot, { x: 9, y: -42, z: 9 }));
  assert.strictEqual(w.reads, n, 'pas même regardé');
  bot.game.dimension = 'overworld';
  bot._mcaSeed = '8';
  w.world.setColumn(0, 0, new Chunk({ minY: -64, worldHeight: 384 }));
  assert.ok(!k.avoid(bot, { x: 9, y: -42, z: 9 }), 'un monde neuf, une autre graine : rien de l\'ancien');
});

test('terrain illisible ou tronçon absent : seules les zones comptent, jamais d\'erreur', () => {
  const at = { x: 5, y: -40, z: 0 };
  const bare = { registry: { biomes: { 10: { name: 'deep_dark' } } }, game: { dimension: 'overworld' }, blockAt: () => ({ biome: { id: 10 } }) };
  for (const bot of [bare, {}, makeBot(makeWorld({ x0: 20, x1: 20, z0: 20, z1: 20 }))]) {
    const k = dd.createDeepDark();
    assert.strictEqual(k.why(bot, at), null);
    k.note(at, dd.worldOf(bot));
    assert.strictEqual(k.why(bot, at), 'zone');
  }
  assert.strictEqual(dd.createDeepDark().why(null, at), null);
});

test('le crieur le plus proche, jusqu\'à quarante-huit blocs', () => {
  const w = makeWorld({ x0: -4, x1: 4, z0: -4, z1: 4 });
  w.put(30, -40, 0, 'sculk_shrieker');
  w.put(-20, -50, 5, 'sculk_shrieker');
  const bot = makeBot(w), k = dd.createDeepDark();
  assert.deepStrictEqual(k.nearestShrieker(bot, { x: 0, y: -45, z: 0 }), { x: -20, y: -50, z: 5, dist: Math.hypot(20, 5, 5) });
  assert.strictEqual(k.nearestShrieker(bot, { x: 0, y: -45, z: 0 }, 12), null);
  assert.strictEqual(k.nearestShrieker(bot, { x: 0, y: 100, z: 0 }), null);
  assert.strictEqual(k.nearestShrieker({}, { x: 0, y: 0, z: 0 }), null);
});

test('la colonne libre la plus proche : jusqu\'au fond, de la place autour, jamais dans l\'inconnu', () => {
  // Un crieur tous les seize blocs au niveau -50, sauf autour de (52, 0). Dans le biome partout : il ne compte pas.
  const w = makeWorld({ x0: -4, x1: 4, z0: -4, z1: 4 });
  for (let x = -64; x < 80; x += 16) for (let z = -64; z < 80; z += 16) if (!(Math.abs(x - 52) < 28 && Math.abs(z) < 28)) w.put(x, -50, z, 'sculk_shrieker');
  for (let x = -64; x < 80; x += 4) for (let z = -64; z < 80; z += 4) w.dark(x, -54, z);
  const bot = makeBot(w, [0, 70, 0]), k = dd.createDeepDark();
  const c = k.nearestClear(bot, { x: 0, y: 70, z: 0 }, { toY: -54 });
  assert.deepStrictEqual(c, { x: 40, z: 0, dist: 40 });
  assert.strictEqual(k.nearestClear(bot, { x: 0, y: 70, z: 0 }, { toY: -20 }).dist, 0, 'moins profond : ici même');
  assert.strictEqual(k.nearestClear(bot, { x: 0, y: 70, z: 0 }, { toY: -54, maxR: 32 }), null);
  const d = k.nearestClear(bot, { x: 50, y: 70, z: 0 }, { toY: -20, minR: 24 });
  assert.ok(d && d.dist >= 24, 'ailleurs que là d\'où l\'on vient');
  assert.strictEqual(k.nearestClear(makeBot(makeWorld({ x0: 0, x1: 0, z0: 0, z1: 0 })), { x: 200, y: 70, z: 200 }, { toY: -54 }), null, 'tronçons absents');
});

test('le cap d\'une galerie : combien de blocs libres dans chaque direction', () => {
  // site10/NethBot3 : le cap choisi au hasard l'a mené sur un crieur, il a marché dessus.
  const w = makeWorld();
  w.put(27, -50, 0, 'sculk_shrieker');
  const bot = makeBot(w), k = dd.createDeepDark(), at = { x: 2, y: -50, z: 0 };
  assert.strictEqual(k.clearRun(bot, at, { dx: 1, dz: 0 }), 9, 'x 3 à 11');
  assert.strictEqual(k.clearRun(bot, at, { dx: -1, dz: 0 }), 24, 'le crieur est de l\'autre côté');
  assert.strictEqual(k.clearRun(bot, at, { dx: 0, dz: 1 }, 12), 12);
  assert.strictEqual(k.clearRun(bot, { x: 14, y: -50, z: 0 }, { dx: 1, dz: 0 }), 0, 'on y est déjà');
  assert.strictEqual(k.clearRun(bot, null, { dx: 1, dz: 0 }), 0);
});

test('l\'alerte d\'un équipier vaut 90 s : personne ne le rejoint, et le butin d\'à côté attend', () => {
  // site8 : NethBot2 arrive en /tpa sur NethBot1, poursuivi depuis 14 s, pour lui offrir une trousse : tué d'un coup de poing (35,41).
  const t = 1000000, m = (name, ago, x = 20, y = -52, z = -28) => ({ name, warden: { at: t - ago, x, y, z } });
  assert.strictEqual(dd.inAlert(m('NethBot1', 30000), t), true);
  assert.strictEqual(dd.inAlert(m('NethBot1', 89000), t), true);
  assert.strictEqual(dd.inAlert(m('NethBot1', 91000), t), false);
  assert.strictEqual(dd.inAlert({ name: 'NethBot1' }, t), false);
  assert.strictEqual(dd.inAlert(null, t), false);
  assert.strictEqual(dd.inAlert({ name: 'x', warden: { at: 'hier' } }, t), false);
  // La dernière alerte connue autour d'un butin : la mienne ou celle d'un équipier, à 32 blocs à plat et 24 de haut.
  const spot = { x: 15, y: -51, z: -30 };
  assert.strictEqual(dd.lastAlertNear([m('NethBot1', 30000), m('NethBot3', 5000, 200), null, { name: 'y' }], spot), t - 30000);
  assert.strictEqual(dd.lastAlertNear([m('NethBot1', 30000, 20, 20)], spot), 0, 'soixante-dix blocs au-dessus');
  assert.deepStrictEqual([46, 48].map((x) => dd.lastAlertNear([m('NethBot1', 30000, x)], spot)), [t - 30000, 0]);
  assert.strictEqual(dd.lastAlertNear([], spot), 0);
  assert.strictEqual(dd.lastAlertNear(undefined, null), 0);
});

test('le pathfinder : une case interdite ne se traverse pas, une fois la garde levée elle redevient ordinaire', () => {
  const { Movements } = require('mineflayer-pathfinder');
  const w = makeWorld();
  const bot = makeBot(w);
  const moves = new Movements(Object.assign(bot, { version: '1.21.4' }));
  let cost = 1000;
  assert.strictEqual(dd.installStepGuard(moves, (p) => (p.x > 5 ? cost : 0)), true);
  assert.strictEqual(dd.installStepGuard(moves, () => 9999), true, 'posée une seule fois');
  assert.strictEqual(moves.exclusionAreasStep.length, 1);
  assert.ok(moves.exclusionStep({ position: new Vec3(6, -40, 0) }) > 100, 'le pathfinder refuse au-delà de 100');
  assert.strictEqual(moves.exclusionStep({ position: new Vec3(4, -40, 0) }), 0);
  cost = 0;
  assert.strictEqual(moves.exclusionStep({ position: new Vec3(6, -40, 0) }), 0);
  const temp = Object.assign(new Movements(bot), moves);
  assert.strictEqual(temp.exclusionAreasStep.length, 1, 'elle suit les réglages temporaires');
  assert.strictEqual(dd.installStepGuard(null, () => 0), false);
});

test('pour les autres modules : avoid(bot, pos), sur le savoir partagé', () => {
  const w = makeWorld();
  w.put(8, -44, 8, 'sculk_shrieker');
  assert.strictEqual(dd.avoid(makeBot(w), { x: 9, y: -42, z: 9 }), true);
  assert.strictEqual(dd.avoid(makeBot(w), { x: 30, y: -42, z: 1 }), false);
  assert.strictEqual(typeof dd.shared.note, 'function');
});
