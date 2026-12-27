'use strict';
/**
 * Les deux pages se CHARGENT vraiment (piège 64 : un `node --check` ne voit ni un
 * module cassé au chargement, ni un nom qui n'existe pas) et démarrent pour chaque rôle.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ouvrir, lire, RACINE } = require('./outils/site.js');

const compte = (role, plus) => ({ id: 1, username: 'essai', role, is_admin: role === 'admin', allowed_modules: null, ...plus });
const demarrer = async site => {
    await site.document.dispatchEvent(new site.fenetre.Event('DOMContentLoaded'));
    await site.horloge.avancer(100);
};

test('chaque script du dossier js est chargé par une page, et existe', () => {
    const cites = new Set(['index.html', 'login.html'].flatMap(p => [...lire(p).matchAll(/<script src="\/js\/([^"?]+)/g)].map(m => m[1])));
    const presents = fs.readdirSync(path.join(RACINE, 'js')).filter(f => f.endsWith('.js'));
    assert.deepEqual([...cites].sort(), presents.sort());
});

for (const page of ['index.html', 'login.html']) {
    test(`${page} : tous les scripts s'évaluent dans l'ordre`, () => {
        const site = ouvrir({ page });
        const noms = [...lire(page).matchAll(/<script src="\/js\/([^"?]+)/g)]
            .map(m => /^const (\w+) = \{/m.exec(lire('js/' + m[1]))).filter(Boolean).map(m => m[1]);
        assert.ok(noms.includes('Auth') && noms.includes('Lang'));
        for (const nom of noms) assert.equal(typeof site.lire(nom), 'object', nom);
    });
}

for (const role of ['admin', 'moderator', 'developer', 'money', 'player', 'spectator', 'rectester', 'trader']) {
    test(`le site démarre pour un compte « ${role} »`, async () => {
        const site = ouvrir({ compte: compte(role), defaut: [] });
        await demarrer(site);
        assert.deepEqual(site.navigations, []);
        assert.equal(site.lire('App').currentView, role === 'trader' ? 'trading' : 'hub');
        assert.equal(site.id('user-name').textContent, 'essai');
        assert.ok(site.contenu().textContent.trim().length > 20);
    });
}

test('sans session, la page renvoie à la connexion', async () => {
    const site = ouvrir({ compte: null });
    await demarrer(site);
    assert.deepEqual(site.navigations, ['/login']);
});

test('aucun script n\'appelle un autre site : la CSP (connect-src \'self\') le refuserait', () => {
    const dehors = fs.readdirSync(path.join(RACINE, 'js')).filter(f => f.endsWith('.js'))
        .flatMap(f => [...lire('js/' + f).matchAll(/(?:fetch|apiCall)\(\s*['"`]https?:[^'"`]*/g)].map(m => `${f} : ${m[0]}`));
    assert.deepEqual(dehors, []);
});
