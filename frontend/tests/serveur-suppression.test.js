'use strict';
/** Supprimer un serveur : ce qui est effacé et ce qui est gardé est dit, avant et après. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { differee, ouvrirServeur } = require('./outils/serveur.js');

const REPONSE = { message: "Serveur 'Survie' supprimé. Ses sauvegardes sont gardées dans data/backups/_supprimes/3-survie." };
// Les deux écrans qui suppriment : page « Supprimer » et bas des réglages
const ECRANS = {
    'page « Supprimer »': async site => { site.lire('ServerView')._deleteServerPrompt(); site.id('sv-delete-input').value = 'Survie'; site.bouton('_confirmDeleteServer').click(); },
    'bas des réglages': async site => {
        site.lire('ServerView').switchTab('settings'); await site.horloge.avancer(300);
        site.bouton("'hosting'").click();
        site.bouton('_showDeleteConfirm').click(); site.id('sv-del-input').value = 'Survie'; site.bouton('SvSettings._confirmDelete(').click();
    },
};
const SERVEURS = { 'GET /api/servers/': [], 'GET /api/servers/{}/properties': { properties: {}, exists: true } };

for (const [ecran, supprimer] of Object.entries(ECRANS)) {
    test(`${ecran} : le message du serveur reste le temps d'être lu`, async () => {
        const site = await ouvrirServeur(null, { ...SERVEURS, 'DELETE /api/servers/{}': REPONSE });
        await supprimer(site);
        await site.horloge.avancer(8000);
        assert.ok(site.toasts().some(t => t.includes(REPONSE.message)), JSON.stringify(site.toasts()));
        assert.equal(site.lire('App').currentView, 'game_server');
    });

    test(`${ecran} : page quittée pendant la suppression, on n'est pas ramené à la liste`, async () => {
        const lente = differee();
        const site = await ouvrirServeur(null, { ...SERVEURS, 'DELETE /api/servers/{}': () => lente.reponse() });
        await supprimer(site);
        await site.horloge.avancer(50);
        await site.lire('App').navigateTo('settings');
        lente.rendre(REPONSE);
        await site.horloge.avancer(100);
        assert.equal(site.lire('App').currentView, 'settings');
        assert.ok(site.toasts().some(t => t.includes(REPONSE.message)), 'la réponse n\'est dite nulle part');
    });
}

test('les avertissements disent, dans les trois langues, que les sauvegardes sont mises de côté', async () => {
    for (const [langue, motif] of [['fr', /mises de côté/], ['en', /set aside/], ['it', /messi da parte/]]) {
        const site = await ouvrirServeur(null, SERVEURS, { langue });
        for (const cle of ['sv.delete_warning', 'sv.cfg.danger_desc', 'gs.delete_warn']) assert.match(site.lire('Lang').t(cle), motif, `${cle} (${langue})`);
    }
});

test('supprimer une sauvegarde : la question parle de la sauvegarde, pas du serveur', async () => {
    const site = await ouvrirServeur('backups', { ...SERVEURS, 'GET /api/servers/{}/backups': { manual: [{ id: 'b_1_2', filename: 'b_1_2.tar.gz', backup_type: 'manual', size_mb: 1, created_at: '' }], auto: [] } });
    site.bouton('_confirmDeleteBackup').click();
    const { t } = site.lire('Lang');
    const question = site.id('sv-bk-b_1_2').textContent;
    assert.ok(!question.includes(site.lire('Lang').t('gs.delete_title')), question);
    assert.ok(question.includes(site.lire('Lang').t('sv.bk.delete_title')), question);
});
