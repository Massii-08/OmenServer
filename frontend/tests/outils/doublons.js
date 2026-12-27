'use strict';
/**
 * Lancé par doublons.test.js avec `--expose-internals`, qui donne accès à acorn, l'analyseur livré dans Node.
 * Entrée : { nom: code } en JSON. Sortie : { objets: nombre lu, doublons: [texte] }.
 */
let acorn;
try { acorn = require('internal/deps/acorn/acorn/dist/acorn'); } catch (e) {
    console.error(`Analyseur acorn introuvable dans Node ${process.version} : adapter son chemin dans outils/doublons.js (${e.message})`);
    process.exit(1);
}
const resultat = { objets: 0, doublons: [] };

/** Refuse deux fois le même nom ; un « get » et un « set » du même nom vont ensemble. */
function comparer(fichier, noms) {
    const vus = new Map();
    for (const { nom, genre, ligne } of noms) {
        const avant = vus.get(nom) || [];
        const ecrase = avant.find(v => v.genre === genre || ![v.genre, genre].every(g => g === 'get' || g === 'set'));
        if (ecrase) resultat.doublons.push(`${fichier} : « ${nom} » ligne ${ecrase.ligne} écrasé par la ligne ${ligne}`);
        vus.set(nom, [...avant, { genre, ligne }]);
    }
}
const cles = liste => liste.filter(p => p.key && !p.computed).map(p => ({
    nom: (p.static ? 'static ' : '') + (p.key.type === 'PrivateIdentifier' ? '#' : '') + String(p.key.name ?? p.key.value),
    genre: p.kind === 'get' || p.kind === 'set' ? p.kind : 'valeur', ligne: p.loc.start.line,
}));

function visiter(noeud, fichier) {
    if (!noeud || typeof noeud !== 'object') return;
    if (noeud.type === 'ObjectExpression') { resultat.objets++; comparer(fichier, cles(noeud.properties)); }
    if (noeud.type === 'ClassBody') comparer(fichier, cles(noeud.body));
    if (noeud.type === 'Program' || noeud.type === 'BlockStatement') {
        comparer(fichier, noeud.body.filter(n => n.type === 'FunctionDeclaration').map(n => ({ nom: n.id.name, genre: 'fonction', ligne: n.loc.start.line })));
    }
    for (const [cle, enfant] of Object.entries(noeud)) if (cle !== 'loc') visiter(enfant, fichier);
}

for (const [fichier, code] of Object.entries(JSON.parse(require('node:fs').readFileSync(0, 'utf8')))) {
    visiter(acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script', locations: true }), fichier);
}
console.log(JSON.stringify(resultat));
