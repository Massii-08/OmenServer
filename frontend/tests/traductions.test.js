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
const { ECRANS } = require('./outils/ecrans.js');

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

/** Un de ces mots entiers (\\b couperait aussi au milieu de « fermerà »). Les noms propres ne comptent pas. */
const contient = (texte, mots, lettres = /(?!)/) => {
    const t = texte.replace(/Français|Nestlé/g, '');
    return lettres.test(t) || new RegExp(`(?<!\\p{L})(${mots})(?!\\p{L})`, 'iu').test(t);
};
const FRANCAIS = 'les|des|du|une|pour|avec|dans|aucune?|erreur|chargement|serveurs|joueurs?|fermer|supprimer|ajouter|recherche|installer|copier';
const francaisEnAnglais = t => contient(t, `${FRANCAIS}|le|la|serveur|nom|entre|bureau|mon \\p{L}+`, /[éèêàçùœ]/);

test('chaque langue est écrite dans sa langue', () => {
    const etranger = {
        fr: t => contient(t, 'della|delle|degli|gli|nessun[ao]?|errore|errori|ricerca|scansione|scansioni|obbligazioni|scadenza|valute|prezzo|minimo|scarica|torna|ferma|raggiunto|elimina|salva|avvia'),
        en: francaisEnAnglais,
        it: t => contient(t, FRANCAIS, /[êçœ]/),
    };
    const melanges = Object.entries(etranger).flatMap(([langue, trouve]) => Object.entries(TEXTES[langue]).filter(([, v]) => trouve(v)).map(([c, v]) => `${langue} ${c} : ${v}`));
    assert.deepEqual(melanges, []);
});

test('site en anglais : aucun texte français sur les écrans', async () => {
    // Guide d'installation et textes de l'agent Diagnostic : en français seulement. Les deux fenêtres ne s'ouvrent plus.
    const A_PART = ['#sysdoc-start-overlay', '.kit-grid', '.proc-list-wrap', '#sysdoc-machine-selector', '#sysdoc-events', '#sysdoc-conn', '#sysdoc-group-count', '#resources-modal', '#mods-modal', '.lang-switcher'];
    const vus = new Map();
    for (const [nom, [api, parcours]] of Object.entries(ECRANS)) {
        const site = ouvrir({ api: api('Alpha'), langue: 'en' });
        site.contenu().innerHTML = '';           // au démarrage, l'application remplace ce texte d'attente et traduit la barre du haut
        site.lire('Lang')._updateSidebar();
        site.lire('App').updateUserInfo();
        await parcours(site, ou => {
            for (const e of site.document.body.tous()) {
                if (/^(script|style)$/.test(e.localName) || A_PART.some(s => e.closest(s))) continue;
                const propres = [...e.childNodes].filter(n => n.localName === undefined).map(n => n.data ?? n.textContent);
                for (const texte of [...propres, ...['placeholder', 'title', 'aria-label'].map(a => e.getAttribute(a) || '')]) {
                    if (francaisEnAnglais(texte) && !vus.has(texte.trim())) vus.set(texte.trim(), `${nom}, ${ou}`);
                }
            }
        }, 'Alpha');
    }
    assert.deepEqual([...vus].map(([texte, ou]) => `${ou} : ${texte}`), []);
});
