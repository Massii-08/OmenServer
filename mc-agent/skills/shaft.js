'use strict';
// UN PUITS PLUTÔT QU'UN ESCALIER (23/12). Un escalier casse trois blocs par niveau : 2,1 s de pioche en pierre, même sans un pas
// de perdu (40 escaliers, 552 niveaux, 29 min de bot). Droit sous ses pieds, un joueur pressé n'en casse qu'un.
// Il regarde quatre niveaux plus bas avant chaque coup, parois comprises. Et un puits laissé ouvert tue celui qui y tombe (22/10 :
// 17 réapparitions) : pour descendre au-delà de quatre niveaux, il pose un bloc au-dessus de sa tête ; sinon, une marche de côté.
// Module PUR : le monde se lit par `at(x, y, z)` ; null = colonne pas chargée, on ne creuse pas vers l'inconnu.
const { WATER, LAVA } = require('./fallCheck');
const { FALLING, HOT, isOpen } = require('./stepTo');

const LOOK = 4;                     // niveaux regardés sous les pieds
const FALL_MAX = 3;                 // blocs de chute ; un de plus et ça blesse
const OPEN_MAX = 4;                 // profondeur d'une colonne laissée ouverte
const LID_MS = 900;                 // un bloc posé se voit en 0,3 s
const MIN_Y = -52;                  // depuis -51 il voit encore la lave de -55 (LOOK) ; plus bas, l'escalier et ses sondages
const OFF = 0.2;                    // plus décalé que ça, il reste accroché au bord de son trou
const DOWN = -1.55;                 // le regard d'un joueur à ses pieds, un peu moins que la verticale
const PLUMB = { dx: 0, dz: 0 };     // « tout droit », pour les capOk des appelants (nids connus, profondeur à garder pour avancer)
const SIDES = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]];
// Le terrain, jamais ce que quelqu'un a posé.
const GROUND = /^(stone|deepslate|granite|diorite|andesite|tuff|calcite|dirt|coarse_dirt|rooted_dirt|grass_block|podzol|mycelium|mud|clay|gravel|sand|red_sand|sandstone|red_sandstone|cobblestone|cobbled_deepslate|smooth_basalt|dripstone_block|moss_block|snow_block|netherrack|(\w+_)?terracotta)$|_ore$/;

const fullTop = (b) => b.boundingBox === 'block' && !(b.shapes && !b.shapes.some((s) => s[4] >= 0.99));

/**
 * PUR — debout en (x, y, z), peut-il casser le bloc qui le porte ? → { why: null, block, fall: blocs de chute à ce coup } ou
 * { why } : 'lava', 'water', 'void' (chute de plus de trois blocs, même un peu plus bas), 'floor' (sol qui brûle ou qui tombe),
 * 'ground' (pas du terrain), 'falling' (gravier au-dessus de sa tête), 'unknown', 'deep'.
 */
function sinkCheck(at, x, y, z) {
  if (y <= MIN_Y) return { why: 'deep' };
  const over = at(x, y + 2, z), block = at(x, y - 1, z);
  if (!over || !block) return { why: 'unknown' };
  if (FALLING.has(over.name)) return { why: 'falling' };
  let fall = 1, run = 0;                                     // `run` : cases vides d'affilée
  for (let k = 1; k <= LOOK || run; k++) {
    const b = at(x, y - k, z);
    for (const [dx, dz] of SIDES) {
      const n = dx || dz ? at(x + dx, y - k, z + dz) : b;
      if (!n) return { why: 'unknown' };
      if (LAVA.has(n.name)) return { why: 'lava' };
      if (WATER.has(n.name)) return { why: 'water' };
    }
    if (k === 1) { if (b.boundingBox !== 'block' || !GROUND.test(b.name)) return { why: 'ground' }; continue; }
    if (isOpen(b)) { if (++run >= FALL_MAX) return { why: 'void' }; continue; }
    if (!fullTop(b) || HOT.has(b.name)) return { why: 'floor' };
    if (FALLING.has(b.name)) { const u = at(x, y - k - 1, z); if (!u || u.boundingBox !== 'block') return { why: 'floor' }; }
    if (run && k === run + 2) fall = run + 1;                // la grotte est juste sous le bloc qu'il casse
    run = 0;
  }
  return { why: null, block, fall };
}

/** PUR — les quatre parois où appuyer le bloc du dessus, celle qu'il regarde d'abord : tourner la tête d'un demi-tour prend 1 s. */
function lidFaces(yaw) {
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  return [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].sort((a, b) => (a[0] * fx + a[2] * fz) - (b[0] * fx + b[2] * fz));
}

module.exports = { sinkCheck, lidFaces, LOOK, FALL_MAX, OPEN_MAX, LID_MS, OFF, DOWN, PLUMB, GROUND };
