'use strict';
// LE CHEMIN PROVISOIRE NE TOUCHE PLUS À LA RECHERCHE (23/12, arène, carteB14/NethBot1 : au pied de son coffre, « No path to the goal! »
// en 1,3 s vers un filon où l'on va tout du long à pied). Le calcul avance par tranches de 40 ms, un chemin provisoire à chacune. La
// bibliothèque (mineflayer-pathfinder 2.4.5, postProcessPath) en recale les cases : au milieu du bloc, pieds sur son dessus. Mais ce
// sont les cases mêmes de la recherche. Après un coffre (0,875), une dalle, un chemin de terre, elle en cherchait donc les voisines un
// étage trop bas ; et la case du but, passée à 88,5, n'était plus reconnue : « No path », ou cinq secondes de calcul pour rien.
// Le chemin rendu est maintenant une copie. Les listes de blocs à casser et à poser, elles, restent communes : l'exécution en retire
// ce qui est fait, et la suite du calcul ne doit pas le redemander.
const AStar = require('mineflayer-pathfinder/lib/astar');

const DONE = Symbol('mca.pathCells');

/** Pour tous les calculs du processus, une seule fois. */
function keepPathCells(proto = AStar.prototype) {
  if (proto[DONE]) return false;
  proto[DONE] = true;
  const make = proto.makeResult;
  proto.makeResult = function pathCells() {
    const r = make.apply(this, arguments);
    r.path = r.path.map((cell) => Object.assign(Object.create(Object.getPrototypeOf(cell)), cell));
    return r;
  };
  return true;
}

module.exports = { keepPathCells };
