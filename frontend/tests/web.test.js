'use strict';
/** Sites web : chaque refus se voit, et une panne ne passe pas pour une liste vide. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir, refus } = require('./outils/site.js');
const { differee } = require('./outils/serveur.js');

const MOTIF = 'Motif donné par le serveur';
const SITE = { id: 2, name: 'Vitrine', site_type: 'static', type_label: 'Statique', port: 3001, status: 'running', url: 'http://localhost:3001', description: '' };

async function ouvrirWeb(api = {}) {
    const site = ouvrir({ api: { 'GET /api/websites': [SITE], ...api } });
    site.lire('App').navigateTo('web');                      // sans attendre : une lecture lente ne bloque pas le test
    await site.horloge.avancer(100);
    return site;
}
const dit = (site, motif) => site.toasts().some(t => t.includes(motif));

for (const [action, route, bouton] of [['arrêter', 'POST /api/websites/{}/stop', 'stopSite'], ['supprimer', 'DELETE /api/websites/{}', 'deleteSite']]) {
    test(`${action} un site : le refus s'affiche`, async () => {
        const site = await ouvrirWeb({ [route]: refus(403, MOTIF) });
        site.bouton(`WebModule.${bouton}`).click();
        await site.horloge.avancer(100);
        assert.ok(dit(site, MOTIF), JSON.stringify(site.toasts()));
    });
}

test('liste impossible à lire : le motif et « Réessayer », puis la liste revient', async () => {
    const site = await ouvrirWeb({ 'GET /api/websites': refus(500, MOTIF) });
    assert.ok(site.id('web-sites-grid').textContent.includes(MOTIF), site.id('web-sites-grid').textContent);
    site.api['GET /api/websites'] = [SITE];
    site.bouton('WebModule.loadSites', site.id('web-sites-grid')).click();
    await site.horloge.avancer(100);
    assert.ok(site.id('web-sites-grid').textContent.includes('Vitrine'));
    // Une panne passagère n'efface pas la liste déjà affichée
    site.api['GET /api/websites'] = refus(502, MOTIF);
    await site.horloge.avancer(7000);
    assert.ok(site.id('web-sites-grid').textContent.includes('Vitrine'));
});

test('journal refusé : le motif s\'affiche, pas « aucun journal »', async () => {
    const site = await ouvrirWeb({ 'GET /api/websites/{}/logs': refus(403, MOTIF) });
    site.bouton('WebModule.showLogs').click();
    await site.horloge.avancer(100);
    assert.ok(site.id('web-site-detail').textContent.includes(MOTIF), site.id('web-site-detail').textContent);
});

test('page quittée pendant son chargement : plus aucune demande', async () => {
    const lente = differee();
    const site = await ouvrirWeb({ 'GET /api/websites': () => lente.reponse() });
    await site.lire('App').navigateTo('settings');
    lente.rendre([SITE]);
    await site.horloge.avancer(100);
    const avant = site.appels.length;
    await site.horloge.avancer(13000);
    assert.ok(!site.appels.slice(avant).some(a => a.url.includes('/websites')));
});

test('formulaire ouvert : le bouton « Nouveau site » suit la permission de l\'API', async () => {
    for (const [compte, visible] of [[{ role: 'admin', is_admin: true }, true], [{ role: 'developer', is_admin: false }, true], [{ role: 'player', is_admin: false }, false]]) {
        const site = ouvrir({ compte: { id: 1, username: 'essai', ...compte, allowed_modules: null }, api: { 'GET /api/websites': [] } });
        site.lire('App').navigateTo('web');
        await site.horloge.avancer(100);
        assert.equal(!!site.bouton('WebModule.showCreateForm'), visible, compte.role);
    }
});

test('supprimer un site : le message du serveur, qui dit où sont les fichiers, reste le temps d\'être lu', async () => {
    const message = "Site 'Vitrine' supprimé. Ses fichiers sont gardés dans ~/omenserver/websites/_supprimes/2-vitrine.";
    const site = await ouvrirWeb({ 'DELETE /api/websites/{}': () => { site.api['GET /api/websites'] = []; return { success: true, message }; } });
    site.bouton('WebModule.deleteSite').click();
    await site.horloge.avancer(8000);
    assert.ok(dit(site, message), JSON.stringify(site.toasts()));
    assert.ok(!site.id('web-sites-grid').textContent.includes('Vitrine'));
});

test('la question dit, dans les trois langues, que les fichiers sont mis de côté', async () => {
    for (const [langue, motif] of [['fr', /mis de côté/], ['en', /set aside/], ['it', /messi da parte/]]) {
        const site = ouvrir({ langue, dialogues: { confirm: () => false }, api: { 'GET /api/websites': [SITE] } });
        site.lire('App').navigateTo('web');
        await site.horloge.avancer(100);
        site.bouton('WebModule.deleteSite').click();
        await site.horloge.avancer(50);
        assert.match(site.dialogues.messages.join(), motif, langue);
        assert.deepEqual(site.ecritures(), []);
    }
});

test('un site qui plante en boucle peut être arrêté, un site éteint se lit « arrêté » et non « exited »', async () => {
    const site = await ouvrirWeb({ 'GET /api/websites': [{ ...SITE, status: 'restarting' }], 'POST /api/websites/{}/stop': { message: 'ok' } });
    assert.ok(site.id('web-sites-grid').textContent.includes(site.lire('Lang').t('sv.restarting')), site.id('web-sites-grid').textContent);
    site.bouton('WebModule.stopSite').click();
    await site.horloge.avancer(50);
    assert.deepEqual(site.ecritures().map(e => `${e.methode} ${e.url}`), ['POST /api/websites/2/stop']);
    for (const status of ['exited', 'created', 'dead', 'stopped']) {
        site.api['GET /api/websites'] = [{ ...SITE, status }];
        await site.lire('WebModule').loadSites();
        const texte = site.id('web-sites-grid').textContent;
        assert.ok(texte.includes(site.lire('Lang').t('web.status_stopped')), `${status} : ${texte}`);
        assert.ok(!site.id('web-sites-grid').innerHTML.includes('undefined'), status);
        assert.ok(site.bouton('WebModule.startSite'), status);
    }
});
