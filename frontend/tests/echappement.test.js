'use strict';
/**
 * Un texte venu d'un autre compte, d'un serveur de jeu, d'un nom de fichier ou
 * d'un catalogue externe reste du TEXTE dans chaque écran : jamais une balise,
 * un attribut, ni du code dans un bouton. Le jeton de session est lisible par
 * tout script de la page, d'où ce contrôle sur les vrais modules.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir } = require('./outils/site.js');
const { HOSTILES, fuites } = require('./outils/pirate.js');
const { ECRANS } = require('./outils/ecrans.js');

for (const [nom, [api, parcours]] of Object.entries(ECRANS)) {
    test(`texte hostile sans effet : ${nom}`, async () => {
        const vues = new Map();
        for (const P of HOSTILES) {
            const site = ouvrir({ api: api(P) });
            const controler = ou => fuites(site.document.body).forEach(f => { if (!vues.has(f)) vues.set(f, ou); });
            await parcours(site, controler, P);
        }
        assert.deepEqual([...vues].map(([f, ou]) => `${ou} : ${f}`), []);
    });
}
