'use strict';
/** AI Harvester, Oracle et extraits de lives : l'état affiché est le vrai, et rien ne travaille après le départ. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir, refus } = require('./outils/site.js');
const { differee } = require('./outils/serveur.js');

const MOTIF = 'Motif donné par le serveur';
const RECOLTE = { job_id: 'h1', feed_key: 'cle-d-essai', status: 'running', tier: 'httpx', counts: { records: 3, done: 1, todo: 2, errors: 0 } };

async function ouvrirEcran(ouvreur, api = {}) {
    const site = ouvrir({ api: { 'GET /api/bots': [], 'GET /api/bots/harvester/status/{}': RECOLTE, ...api } });
    await site.lire('App').navigateTo('bots');
    site.lire('BotsModule')[ouvreur]();                       // sans attendre : une lecture lente ne bloque pas le test
    await site.horloge.avancer(100);
    return site;
}
const dit = (site, motif) => site.toasts().some(t => t.includes(motif));
const surReglages = site => site.contenu().textContent.includes(site.lire('Lang').t('settings.title'));

// ------------------------------------------------------------------ AI Harvester

test('Harvester arrêté : l\'état affiché passe à « stopped »', async () => {
    const site = await ouvrirEcran('openHarvester', { 'GET /api/bots/harvester/active': RECOLTE, 'POST /api/bots/harvester/stop/{}': appel => { site.api['GET /api/bots/harvester/status/{}'] = { ...RECOLTE, status: 'stopped' }; return {}; } });
    site.bouton('HarvesterModule.stop()').click();
    await site.horloge.avancer(100);
    assert.equal(site.id('hrv-status').textContent, 'stopped');
});

test('Harvester : arrêt refusé, le motif s\'affiche et le suivi continue', async () => {
    const site = await ouvrirEcran('openHarvester', { 'GET /api/bots/harvester/active': RECOLTE, 'POST /api/bots/harvester/stop/{}': refus(500, MOTIF) });
    site.bouton('HarvesterModule.stop()').click();
    await site.horloge.avancer(100);
    assert.ok(dit(site, MOTIF));
    const avant = site.appels.length;
    await site.horloge.avancer(4000);
    assert.ok(site.appels.slice(avant).some(a => a.url.includes('/status/')));
});

for (const appui of ['viewData()', "download('csv')"]) {
    test(`Harvester : ${appui} refusé, le motif s'affiche`, async () => {
        const site = await ouvrirEcran('openHarvester', { 'GET /api/bots/harvester/active': RECOLTE, 'GET /api/bots/harvester/data/{}': refus(404, MOTIF) });
        site.bouton(`HarvesterModule.${appui}`).click();
        await site.horloge.avancer(100);
        assert.ok(dit(site, MOTIF));
    });
}

test('Harvester : page quittée pendant l\'ouverture ou le lancement, l\'autre page reste', async () => {
    const lente = differee();
    let site = await ouvrirEcran('openHarvester', { 'GET /api/bots/harvester/active': () => lente.reponse() });
    await site.lire('App').navigateTo('settings');
    lente.rendre(null);
    await site.horloge.avancer(100);
    assert.ok(surReglages(site), 'le formulaire a remplacé la page ouverte');

    const lancement = differee();
    site = await ouvrirEcran('openHarvester', { 'GET /api/bots/harvester/active': 'null', 'POST /api/bots/harvester/run': () => lancement.reponse() });
    site.bouton('HarvesterModule.start()').click();
    await site.horloge.avancer(50);
    await site.lire('App').navigateTo('settings');
    lancement.rendre({ job_id: 'h2', feed_key: 'cle-d-essai' });
    await site.horloge.avancer(100);
    assert.ok(surReglages(site), 'le suivi a remplacé la page ouverte');
    const avant = site.appels.length;
    await site.horloge.avancer(9000);
    assert.ok(!site.appels.slice(avant).some(a => a.url.includes('/harvester/')), 'un suivi tourne encore');
});

test('Harvester : page quittée en pleine récolte, plus aucune demande', async () => {
    const site = await ouvrirEcran('openHarvester', { 'GET /api/bots/harvester/active': RECOLTE });
    await site.lire('App').navigateTo('settings');
    const avant = site.appels.length;
    await site.horloge.avancer(9000);
    assert.ok(!site.appels.slice(avant).some(a => a.url.includes('/harvester/')));
});

// ------------------------------------------------------------------ Oracle

test('Oracle : page quittée pendant le chargement, plus aucune demande', async () => {
    const lente = differee();
    const site = await ouvrirEcran('openOracle', { 'GET /api/bots/oracle/snapshot': () => lente.reponse() });
    await site.lire('App').navigateTo('settings');
    lente.rendre({});
    await site.horloge.avancer(100);
    const avant = site.appels.length;
    await site.horloge.avancer(95000);
    assert.ok(!site.appels.slice(avant).some(a => a.url.includes('/oracle/')));
});

// ------------------------------------------------------------------ extraits de lives

test('Extraits : jours changés vite, c\'est le dernier choix qui s\'affiche', async () => {
    const lente = differee();
    const jour = date => ({ jours: [{ date, lives: [], total_octets: 0 }] });
    const site = await ouvrirEcran('openClipping', { 'GET /api/clipping/montages': { jours: [] }, 'GET /api/clipping/cle': { active: false },
        'GET /api/clipping/extraits': appel => (appel.url.endsWith('=14') ? lente.reponse() : jour(appel.url.endsWith('=1') ? '2026-12-27' : '2026-12-25')) });
    const choix = site.document.querySelector('[data-clp-jours]');
    for (const n of ['14', '1']) { choix.value = n; await choix.dispatchEvent(new site.fenetre.Event('change', { bubbles: true })); }
    await site.horloge.avancer(100);
    lente.rendre(jour('2026-12-14'));
    await site.horloge.avancer(100);
    const texte = site.id('clp-body').textContent;
    assert.ok(texte.includes('2026-12-27') && !texte.includes('2026-12-14'), texte);
});
