'use strict';
/** Changer de page, de langue ou revenir en arrière : on arrive au bon endroit, et l'ancienne page ne travaille plus. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir, refus } = require('./outils/site.js');
const { fiche, differee, ouvrirServeur } = require('./outils/serveur.js');

const LISTES = { 'GET /api/servers': [], 'GET /api/servers/': [], 'GET /api/bots': [], 'GET /api/websites': [] };
const FICHES = plus => ({ 'GET /api/servers/{}': appel => fiche({ id: Number(appel.url.split('/')[3]), name: appel.url.endsWith('/3') ? 'Alpha' : 'Beta', ...plus }) });
/** Ouvre le site comme le navigateur : App.init() au chargement de la page. */
async function demarrer(api = {}, options = {}) {
    const site = ouvrir({ api: { ...LISTES, ...api }, ...options });
    await site.document.dispatchEvent(new site.fenetre.Event('DOMContentLoaded'));
    await site.horloge.avancer(100);
    return site;
}

test('changement de langue : on reste sur le même serveur', async () => {
    const site = await ouvrirServeur(null, FICHES());
    site.lire('Lang').set('en');
    await site.horloge.avancer(100);
    assert.match(site.contenu().textContent, /Alpha/);
    assert.ok(!site.appels.some(a => /servers\/(undefined|null)/.test(a.url)), 'un serveur « undefined » est demandé');
});

test('bouton Précédent du navigateur : la page du bon serveur revient', async () => {
    const site = await demarrer(FICHES());
    await site.lire('App').navigateTo('server_view', 3);
    await site.lire('App').navigateTo('settings');
    await site.fenetre.dispatchEvent(Object.assign(new site.fenetre.Event('popstate'), { state: { view: 'server_view', data: 3 } }));
    await site.horloge.avancer(100);
    assert.match(site.contenu().textContent, /Alpha/);
    assert.ok(!site.appels.some(a => /servers\/(undefined|null)/.test(a.url)));
});

test('première page lente ou en panne : le thème, la langue et la surveillance démarrent quand même', async () => {
    for (const reponse of [() => new Promise(() => {}), refus(500, 'panne')]) {
        const site = ouvrir({ api: { ...LISTES, 'GET /api/servers/games': reponse } });
        site.stockage.set('omen-accent', 'violet');
        site.fenetre.location.hash = '#game_server';
        await site.document.dispatchEvent(new site.fenetre.Event('DOMContentLoaded'));
        await site.horloge.avancer(100);
        assert.equal(site.document.documentElement.getAttribute('data-accent'), 'violet');
        assert.ok(site.horloge.periodiques() >= 2, 'ni surveillance ni suivi des travaux');
    }
});

test('un clic pendant le chargement de la première page compte dans l\'historique', async () => {
    const lente = differee();
    const site = ouvrir({ api: { ...LISTES, 'GET /api/servers/games': () => lente.reponse() } });
    site.fenetre.location.hash = '#game_server';
    await site.document.dispatchEvent(new site.fenetre.Event('DOMContentLoaded'));
    await site.horloge.avancer(100);
    await site.lire('App').navigateTo('settings');
    lente.rendre({ games: [] });
    await site.horloge.avancer(100);
    assert.equal(site.history.state.view, 'settings');
    assert.ok(site.contenu().textContent.includes(site.lire('Lang').t('settings.title')), 'la première page a remplacé celle du clic');
});
