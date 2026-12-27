'use strict';
/**
 * Textes hostiles et détecteur : un texte venu d'ailleurs (nom, fichier, message)
 * ne doit JAMAIS créer une balise, un attribut, ni du code dans un onclick="…".
 */

/** Chaque texte tente les trois sorties : le texte, l'attribut, la chaîne JavaScript. */
const HOSTILES = [
    `x');PIRATE();('"><x-pirate>`,
    `x\\');PIRATE();//"><x-pirate>`,
];

/** Code d'un gestionnaire sans ses chaînes littérales. */
function horsChaines(code) {
    let reste = '';
    for (let i = 0; i < code.length; i++) {
        const q = code[i];
        if (q !== "'" && q !== '"' && q !== '`') { reste += q; continue; }
        for (i++; i < code.length && code[i] !== q; i++) if (code[i] === '\\') i++;
    }
    return reste;
}

/** Liste des endroits où un texte hostile est sorti de sa place. */
function fuites(racine) {
    const trouvees = [];
    for (const e of racine.tous()) {
        const ou = `<${e.localName}${e.id ? ' id=' + e.id : ''}>`;
        if (e.localName === 'x-pirate') { trouvees.push(`balise créée dans <${e.parentNode.localName} class="${e.parentNode.className || ''}">`); continue; }
        for (const [nom, valeur] of e.attributs) {
            if (/pirate|[<'"]/i.test(nom)) trouvees.push(`attribut ajouté sur ${ou} : ${nom}`);
            if (/^on/.test(nom)) {
                if (horsChaines(valeur).includes('PIRATE')) trouvees.push(`code injecté dans ${nom} de ${ou} : ${valeur.slice(0, 80)}`);
                else try { new Function('event', valeur); } catch (_) { trouvees.push(`${nom} cassé sur ${ou} : ${valeur.slice(0, 80)}`); }
            }
            if (/^(href|src)$/.test(nom) && /^\s*javascript:/i.test(valeur)) trouvees.push(`${nom} exécutable sur ${ou}`);
        }
    }
    return [...new Set(trouvees)];
}

module.exports = { HOSTILES, fuites };
