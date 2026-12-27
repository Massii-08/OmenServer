'use strict';
/** Double clic : une seule demande part, et le bouton revient ensuite, même après un refus. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir, refus } = require('./outils/site.js');
const { fiche, differee, ouvrirServeur } = require('./outils/serveur.js');

const TACHE = { id: 5, server_id: 3, bot_id: null, task_type: 'backup', interval_hours: 6, enabled: true, schedule_time: null, schedule_days: null, last_run: null, next_run: null };
const SAUVEGARDE = { id: 'b_1_2', filename: 'b_1_2.tar.gz', backup_type: 'manual', size_mb: 1, created_at: '' };
const LECTURES = {
    'GET /api/servers/': [fiche()], 'GET /api/servers': [fiche()], 'GET /api/bots': [{ id: 2, name: 'Robot', bot_type: 'python', status: 'stopped', owner_id: 1 }],
    'GET /api/servers/{}/backups': { manual: [SAUVEGARDE], auto: [] }, 'GET /api/servers/{}/properties': { properties: {}, exists: true },
    'GET /api/scheduler/server/{}': [TACHE], 'GET /api/scheduler/bot/{}': [{ ...TACHE, id: 6, server_id: null, bot_id: 2, task_type: 'bot_start' }],
};

const onglet = nom => api => ouvrirServeur(nom, { ...LECTURES, ...api });
async function accueil(api) {
    const site = ouvrir({ api: { 'GET /api/servers/{}': fiche(), ...LECTURES, ...api } });
    await site.lire('App').navigateTo('hub');
    await site.horloge.avancer(500);
    return site;
}
async function bots(api) {
    const site = await accueil(api);
    await site.lire('App').navigateTo('bots');
    await site.horloge.avancer(200);
    await site.lire('BotsModule').showScheduler(2);
    return site;
}
const TOGGLE = 'POST /api/scheduler/{}/toggle', CREER = 'POST /api/scheduler/', EFFACER = 'DELETE /api/scheduler/{}';

// [écran, ouverture, bouton (son onclick), route, préparation]
const CAS = [
    ['serveur : créer une tâche', onglet('scheduler'), '_createTask', CREER],
    ['serveur : pause d\'une tâche', onglet('scheduler'), '_toggleTask', TOGGLE],
    ['serveur : supprimer une tâche', onglet('scheduler'), '_deleteTask', EFFACER],
    ['accueil : créer une tâche', accueil, '_createScheduledTask', CREER],
    ['accueil : pause d\'une tâche', accueil, '_toggleHubTask', TOGGLE],
    ['accueil : supprimer une tâche', accueil, '_deleteHubTask', EFFACER],
    ['bot : créer une tâche', bots, 'createBotTask', CREER],
    ['bot : pause d\'une tâche', bots, 'toggleBotTask', TOGGLE],
    ['bot : supprimer une tâche', bots, 'deleteBotTask', EFFACER],
    ['restaurer une sauvegarde', onglet('backups'), '_restoreBackup', 'POST /api/servers/{}/restore/{}'],
    ['supprimer une sauvegarde', onglet('backups'), '_deleteBackup(', 'DELETE /api/servers/{}/backups/{}', site => site.bouton('_confirmDeleteBackup').click()],
    ['créer une sauvegarde', onglet('backups'), '_createBackup', 'POST /api/servers/{}/backup'],
    ['supprimer un serveur, page « Supprimer »', onglet(null), '_confirmDeleteServer', 'DELETE /api/servers/{}', site => {
        site.lire('ServerView')._deleteServerPrompt(); site.id('sv-delete-input').value = 'Survie';
    }],
    ['supprimer un serveur, bas des réglages', onglet('settings'), 'SvSettings._confirmDelete(', 'DELETE /api/servers/{}', site => {
        site.bouton("'hosting'").click(); site.bouton('_showDeleteConfirm').click(); site.id('sv-del-input').value = 'Survie';
    }],
];

for (const [nom, ouvrirEcran, geste, route, preparer] of CAS) {
    test(`${nom} : un double clic n'envoie qu'une demande, un refus rend le bouton`, async () => {
        const lente = differee();
        const site = await ouvrirEcran({ [route]: () => lente.reponse() });
        if (preparer) preparer(site);
        const bouton = site.bouton(geste);
        bouton.click();
        await site.horloge.avancer(50);
        assert.equal(bouton.disabled, true, 'le bouton reste cliquable pendant l\'envoi');
        bouton.click();
        await site.horloge.avancer(50);
        assert.equal(site.ecritures().length, 1);
        lente.rendre(refus(409, 'refus de test'));
        await site.horloge.avancer(50);
        assert.ok(!bouton.disabled, 'le bouton ne revient pas');
    });
}

test('une exception pendant l\'envoi rend aussi le bouton', async () => {
    const site = ouvrir();
    const bouton = site.document.createElement('button');
    await assert.rejects(site.lire('Auth').unSeulEnvoi(bouton, async () => { throw new Error('panne'); }), /panne/);
    assert.ok(!bouton.disabled);
});

test('pause : le bouton ne revient qu\'une fois la liste relue, sinon un second clic annule le premier', async () => {
    const site = await onglet('scheduler')({ [TOGGLE]: { enabled: false } });
    const lente = differee();
    site.api['GET /api/scheduler/server/{}'] = () => lente.reponse();
    const bouton = site.bouton('_toggleTask');
    bouton.click();
    await site.horloge.avancer(50);
    bouton.click();
    await site.horloge.avancer(50);
    assert.equal(site.ecritures().length, 1);
    lente.rendre([{ ...TACHE, enabled: false }]);
    await site.horloge.avancer(50);
    assert.ok(!site.bouton('_toggleTask').disabled);
});
