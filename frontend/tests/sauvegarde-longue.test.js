'use strict';
/** Sauvegarde ou restauration longue : le site la suit jusqu'au bout, sans l'annoncer ratée ni réussie trop tôt. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { refus } = require('./outils/site.js');
const { differee, ouvrirServeur } = require('./outils/serveur.js');

const ETAT = 'GET /api/servers/{}/backup-status', CREER = 'POST /api/servers/{}/backup', RESTAURER = 'POST /api/servers/{}/restore/{}';
const LISTE = { manual: [{ id: 'b_1_2', filename: 'b_1_2.tar.gz', backup_type: 'manual', size_mb: 1, created_at: '' }], auto: [] };
const REPOS = { operation: null, last: null };
const enCours = operation => ({ operation, last: null });
const fini = (operation, ok, message = 'Détail <b>brut</b>') => ({ operation: null, last: { operation, ok, message, finished_at: '2026-12-27T10:00:00Z' } });
const longue = operation => ({ statut: 202, corps: { status: 'running', operation } });

const ouvrir = (api = {}, options) => ouvrirServeur('backups', {
    'GET /api/servers/{}/backups': LISTE, 'GET /api/servers/': [], [ETAT]: REPOS,
    [CREER]: longue('sauvegarde'), [RESTAURER]: longue('restauration'), ...api,
}, options);
const lectures = (site, fin = '/backup-status') => site.appels.filter(a => a.methode === 'GET' && a.url.endsWith(fin)).length;
const message = site => site.id('sv-backup-msg').textContent;
const dit = (site, cle) => message(site).includes(site.lire('Lang').t(cle));
const bloques = site => [site.id('sv-backup-btn'), site.bouton('_restoreBackup')].map(b => !!b.disabled);
async function lancer(site, geste, operation) {
    site.api[ETAT] = enCours(operation);
    site.bouton(geste).click();
    await site.horloge.avancer(100);
}
const GESTES = [['_createBackup', 'sauvegarde', 'sv.bk.long_backup', 'sv.bk.created'], ['_restoreBackup', 'restauration', 'sv.bk.long_restore', 'sv.bk.restored']];

for (const [geste, operation, duree, reussite] of GESTES) {
    test(`${operation} longue : dite en cours, boutons bloqués, puis réussie`, async () => {
        const site = await ouvrir();
        await lancer(site, geste, operation);
        assert.ok(dit(site, duree), message(site));
        assert.deepEqual(bloques(site), [true, true]);
        await site.lire('ServerView')._loadBackups();
        assert.deepEqual(bloques(site), [true, true], 'la liste relue rend les boutons');
        const avant = lectures(site);
        await site.horloge.avancer(15000);
        assert.equal(lectures(site) - avant, 3, 'une demande toutes les 5 s');

        site.api[ETAT] = fini(operation, true);
        const listes = lectures(site, '/backups');
        await site.horloge.avancer(5000);
        assert.ok(dit(site, reussite) && message(site).includes('Détail <b>brut</b>'), message(site));
        assert.equal(site.id('sv-backup-msg').querySelector('b'), null);
        assert.deepEqual(bloques(site), [false, false]);
        assert.equal(lectures(site, '/backups') - listes, 1);
        const apres = lectures(site);
        await site.horloge.avancer(20000);
        assert.equal(lectures(site), apres, 'le suivi continue après la fin');
    });

    test(`${operation} longue : échec, ou fin inconnue (site redémarré), jamais « réussie »`, async () => {
        for (const [etat, attendu] of [[fini(operation, false), 'Détail <b>brut</b>'], [REPOS, null]]) {
            const site = await ouvrir();
            await lancer(site, geste, operation);
            site.api[ETAT] = etat;
            await site.horloge.avancer(5000);
            assert.ok(attendu ? message(site).includes(attendu) : dit(site, 'sv.bk.unknown_end'), message(site));
            assert.ok(!dit(site, reussite), message(site));
            assert.deepEqual(bloques(site), [false, false]);
        }
    });
}

test('onglet ouvert pendant une opération : même affichage, même suivi', async () => {
    const site = await ouvrir({ [ETAT]: enCours('restauration') });
    assert.ok(dit(site, 'sv.bk.long_restore'), message(site));
    assert.deepEqual(bloques(site), [true, true]);
    site.api[ETAT] = fini('restauration', true);
    await site.horloge.avancer(5000);
    assert.ok(dit(site, 'sv.bk.restored'), message(site));
    assert.deepEqual(bloques(site), [false, false]);
});

test('onglet ouvert au repos : rien d\'annoncé, une seule demande', async () => {
    const site = await ouvrir({ [ETAT]: fini('sauvegarde', true) });
    await site.horloge.avancer(20000);
    assert.equal(message(site), '');
    assert.equal(lectures(site), 1);
});

test('panne passagère : le suivi reprend ; accès retiré : il s\'arrête et le dit', async () => {
    const site = await ouvrir();
    await lancer(site, '_createBackup', 'sauvegarde');
    for (const panne of [new Error('réseau'), refus(502), refus(429)]) {
        site.api[ETAT] = panne;
        await site.horloge.avancer(5000);
        assert.deepEqual(bloques(site), [true, true]);
    }
    site.api[ETAT] = refus(403, 'Accès refusé');
    await site.horloge.avancer(5000);
    assert.ok(message(site).includes('Accès refusé'), message(site));
    const avant = lectures(site);
    await site.horloge.avancer(20000);
    assert.equal(lectures(site), avant);
});

test('onglet ou page quittés : le suivi s\'arrête ; rouvert plusieurs fois, il ne se cumule pas', async () => {
    const site = await ouvrir({ [ETAT]: enCours('sauvegarde') });
    const SV = site.lire('ServerView');
    const quitter = [() => SV.switchTab('history'), () => SV._deleteServerPrompt(), () => site.lire('App').navigateTo('settings')];
    for (const partir of quitter) {
        SV.switchTab('backups'); SV.switchTab('backups');
        await site.horloge.avancer(200);
        let avant = lectures(site);
        await site.horloge.avancer(10000);
        assert.equal(lectures(site) - avant, 2, 'suivis cumulés ou absents');
        await partir();
        avant = lectures(site);
        await site.horloge.avancer(20000);
        assert.equal(lectures(site), avant, 'le suivi continue');
    }
});

test('réponse en retard : la page d\'un autre serveur ne change pas', async () => {
    for (const route of [ETAT, CREER]) {
        const lente = differee();
        const site = await ouvrir();
        site.api[route] = appel => (appel.url.includes('/3/') ? lente.reponse() : REPOS);
        if (route === ETAT) site.lire('ServerView').switchTab('backups');
        else site.bouton('_createBackup').click();
        await site.horloge.avancer(200);
        await site.lire('App').navigateTo('server_view', 4);
        site.lire('ServerView').switchTab('backups');
        await site.horloge.avancer(200);
        const avant = lectures(site);
        lente.rendre(route === ETAT ? enCours('sauvegarde') : longue('sauvegarde'));
        await site.horloge.avancer(20000);
        assert.equal(message(site), '', route);
        assert.deepEqual(bloques(site), [false, false], route);
        assert.equal(lectures(site), avant, route);
    }
});

test('sauvegarde planifiée : elle ne laisse pas de résultat, l\'ancien n\'est pas remontré', async () => {
    const ancien = fini('restauration', true).last;
    const site = await ouvrir({ [ETAT]: { operation: 'sauvegarde', last: ancien } });
    await site.horloge.avancer(100);
    assert.ok(dit(site, 'sv.bk.long_backup'), message(site));
    site.api[ETAT] = { operation: null, last: ancien };
    await site.horloge.avancer(5000);
    assert.ok(dit(site, 'sv.bk.unknown_end'), message(site));
    assert.deepEqual(bloques(site), [false, false]);
});
