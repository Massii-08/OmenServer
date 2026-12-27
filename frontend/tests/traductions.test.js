'use strict';
/**
 * Les trois langues disent la même chose. `Lang.t` rend le NOM de la clé quand elle manque
 * (piège 12) : une clé oubliée s'affiche telle quelle, sans aucune erreur.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ouvrir, lire, RACINE } = require('./outils/site.js');

const LANGUES = ['fr', 'en', 'it'];
const { translations: TEXTES } = ouvrir().lire('Lang');
const SOURCES = ['index.html', 'login.html', ...fs.readdirSync(path.join(RACINE, 'js')).filter(f => f.endsWith('.js')).map(f => 'js/' + f)];

test('mêmes clés dans les trois langues, aucune vide', () => {
    assert.deepEqual(Object.keys(TEXTES).sort(), [...LANGUES].sort());
    const toutes = Object.keys(TEXTES.fr);
    assert.ok(toutes.length > 2000);
    for (const langue of LANGUES) {
        assert.deepEqual(Object.keys(TEXTES[langue]).filter(c => !(c in TEXTES.fr)), [], `en trop en « ${langue} »`);
        assert.deepEqual(toutes.filter(c => !(c in TEXTES[langue])), [], `absentes en « ${langue} »`);
        assert.deepEqual(toutes.filter(c => TEXTES.fr[c] && !String(TEXTES[langue][c]).trim()), [], `vides en « ${langue} »`);
    }
});

test('aucune clé écrite deux fois dans une langue (la première serait perdue)', () => {
    // Une chaîne suivie de « : » est une clé ; les autres sont des textes
    const source = lire('js/lang.js');
    const debuts = LANGUES.map(l => source.search(new RegExp(`^        ${l}: \\{`, 'm')));
    assert.ok(debuts.every(d => d > 0), 'blocs de langue introuvables');
    LANGUES.forEach((langue, i) => {
        const bloc = source.slice(debuts[i], source.indexOf('\n        }', debuts[i]));
        const vues = new Set(), doubles = [];
        for (const m of bloc.matchAll(/'((?:[^'\\\n]|\\.)*)'(\s*:)?|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g)) {
            if (!m[2]) continue;
            if (vues.has(m[1])) doubles.push(m[1]);
            vues.add(m[1]);
        }
        assert.ok(vues.size > 2000, `${langue} : ${vues.size} clés lues`);
        assert.deepEqual(doubles, [], langue);
    });
});

test('mêmes variables ({n}, ${name}…) dans les trois langues', () => {
    const variables = texte => [...new Set(String(texte).match(/\$?\{\w+\}/g) || [])].sort().join(' ');
    const ecarts = Object.keys(TEXTES.fr).filter(c => LANGUES.some(l => variables(TEXTES[l][c]) !== variables(TEXTES.fr[c])));
    assert.deepEqual(ecarts, []);
});

test('chaque clé demandée par le site existe', () => {
    const absentes = [];
    let lues = 0;
    for (const fichier of SOURCES) {
        // Lang.t('a.b'), t('a.b') ; une clé construite (t('a.b_' + x), t(`a.b_${x}`)) : au moins une clé commence ainsi
        for (const m of lire(fichier).matchAll(/(?<![\w$])(?:Lang\.)?t\(\s*(?:'([\w.]+)'|"([\w.]+)"|`([\w.]+)(`|\$\{))\s*(\+)?/g)) {
            const cle = m[1] || m[2] || m[3];
            if (!cle.includes('.')) continue;
            lues++;
            const construite = m[4] === '${' || m[5];
            const trouvee = construite ? Object.keys(TEXTES.fr).some(c => c.startsWith(cle)) : cle in TEXTES.fr;
            if (!trouvee) absentes.push(`${fichier} : ${cle}`);
        }
    }
    assert.ok(lues > 2000, `${lues} clés lues`);
    assert.deepEqual(absentes, []);
});
