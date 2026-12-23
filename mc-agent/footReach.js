'use strict';
// JUSQU'OÙ VA-T-IL À PIED ? (23/12, carteC7/NethBot2) — sorti de son abri « avec succès », il était au fond d'une fosse de
// quatre blocs dont deux parois étaient percées : plus « dans un puits », pas dehors pour autant. Il a visé six arbres
// pendant trois minutes sans faire un pas, et posé son home `safe` au fond du trou.
// Parcours borné des cases où un joueur tient debout, SANS CASSER NI POSER : marche, saut d'un bloc, chute de trois, nage.
// Module PUR : lit des blocs par `read(x, y, z)`. Un bloc illisible ne permet pas de conclure (null).

const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const FREE_DIST = 5;                   // à cinq blocs de là, il n'est plus enfermé
const RANGE = 8;                       // les détours comptent, pas au-delà
const MAX_DROP = 3;
const MAX_CELLS = 600;
const CLIMB_RE = /^(water|flowing_water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass|ladder|vine|scaffolding)$/;
const OPENS_RE = /^(?!iron_).*_(door|trapdoor|fence_gate)$/;
const TALL_RE = /_(fence|fence_gate|wall)$/;   // un bloc et demi : on ne saute pas dessus

/**
 * PUR — peut-il aller à pied jusqu'à une case qui vérifie `goal({x, y, z, d})` (d : distance à plat depuis `from`) ?
 * → true | false | null (un bloc illisible sur le chemin).
 */
function canWalkTo(read, from, goal) {
  let unknown = false;
  const at = (x, y, z) => {
    let b = null;
    try { b = read(x, y, z); } catch (e) { b = null; }
    if (!b) unknown = true;
    return b;
  };
  const full = (b) => !!b && b.boundingBox === 'block' && !OPENS_RE.test(b.name || '');
  const free = (b) => !!b && !full(b) && b.name !== 'lava';
  const climbs = (b) => !!b && CLIMB_RE.test(b.name || '');
  const s = { x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z) };
  if (full(at(s.x, s.y, s.z))) s.y++;  // debout sur une dalle, un chemin, de la terre labourée
  const todo = [s];
  const seen = new Set([`${s.x},${s.y},${s.z}`]);
  const push = (x, y, z) => {
    const k = `${x},${y},${z}`;
    if (seen.has(k) || Math.max(Math.abs(x - s.x), Math.abs(z - s.z)) > RANGE) return;
    seen.add(k);
    todo.push({ x, y, z });
  };
  for (let i = 0; i < todo.length && i < MAX_CELLS; i++) {
    const { x, y, z } = todo[i];
    if (goal({ x, y, z, d: Math.max(Math.abs(x - s.x), Math.abs(z - s.z)) })) return true;
    if (climbs(at(x, y, z))) for (const dy of [1, -1]) if (climbs(at(x, y + dy, z))) push(x, y + dy, z);
    for (const [dx, dz] of SIDES) {
      const nx = x + dx, nz = z + dz;
      const feet = at(nx, y, nz);
      if (!free(at(nx, y + 1, nz))) continue;
      if (!free(feet)) {
        if (full(feet) && !TALL_RE.test(feet.name || '') && free(at(x, y + 2, z)) && free(at(nx, y + 2, nz))) push(nx, y + 1, nz);
        continue;
      }
      for (let d = 0; d <= MAX_DROP; d++) {
        const below = at(nx, y - d - 1, nz);
        if (climbs(at(nx, y - d, nz)) || full(below)) { push(nx, y - d, nz); break; }
        if (!free(below)) break;       // de la lave, ou l'inconnu
      }
    }
  }
  return unknown ? null : false;
}

/** PUR — enfermé : nulle part où aller à cinq blocs. */
const enclosed = (read, from) => canWalkTo(read, from, (c) => c.d >= FREE_DIST) === false;

module.exports = { canWalkTo, enclosed };
