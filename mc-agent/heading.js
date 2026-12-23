'use strict';
// UN SEUL ENDROIT LIT LE REGARD (23/12). Mineflayer écrit yaw = atan2(−dx, −dz) : 0 = nord (−z), π/2 = ouest, π = sud, −π/2 = est.
// On avance donc vers (−sin, −cos). Sept endroits avaient écrit `+cos`, ou « 0 = sud » : juste à l'est et à l'ouest, à l'opposé au nord
// et au sud. Le bot creusait derrière lui, et un quart de tour après un trou le ramenait une fois sur deux au cap déjà refusé.

const CAPS = [[0, -1], [-1, 0], [0, 1], [1, 0]];               // yaw 0, π/2, π, 3π/2

/** PUR — le cap que regarde ce yaw, un des quatre : {dx, dz}. */
function ahead(yaw) {
  const q = Math.round((Number.isFinite(yaw) ? yaw : 0) / (Math.PI / 2));
  const [dx, dz] = CAPS[((q % 4) + 4) % 4];
  return { dx, dz };
}

/** PUR — le yaw qui regarde ce cap : l'inverse exact d'`ahead`. */
function yawOf(dir) {
  if (!dir || dir.dz < 0) return 0;
  if (dir.dx < 0) return Math.PI / 2;
  return dir.dz > 0 ? Math.PI : -Math.PI / 2;
}

module.exports = { ahead, yawOf };
