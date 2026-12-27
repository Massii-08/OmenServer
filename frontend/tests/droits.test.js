'use strict';
/** Partage d'un serveur : seules les actions que le serveur acceptera sont proposées. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir } = require('./outils/site.js');
const { fiche, ouvrirServeur } = require('./outils/serveur.js');

const AMI = { id: 9, username: 'ami', role: 'player', is_admin: false, allowed_modules: null };
const LECTURES = { 'GET /api/servers/{}/properties': { properties: {}, exists: true } };

for (const [niveau, permis] of [['owner', true], ['manage', false], ['start', false], ['view_only', false]]) {
    test(`accès « ${niveau} » : « Supprimer le serveur » ${permis ? 'proposé' : 'absent'}`, async () => {
        const site = await ouvrirServeur(null, LECTURES, { compte: AMI, fiche: { access_level: niveau, owner_id: permis ? AMI.id : 1 } });
        assert.equal(!!site.bouton('_deleteServerPrompt'), permis, 'menu du serveur');
        if (niveau !== 'owner' && niveau !== 'manage') return; // pas d'onglet Réglages
        site.lire('ServerView').switchTab('settings');
        await site.horloge.avancer(300);
        site.bouton("'hosting'").click();
        assert.ok(site.bouton('_saveResources'), 'les ressources restent réglables');
        assert.equal(!!site.bouton('_showDeleteConfirm'), permis, 'bas des réglages');
    });
}

const tache = id => ({ id, server_id: id, bot_id: null, task_type: 'backup', interval_hours: 6, enabled: true, schedule_time: null, schedule_days: null });
async function accueil(serveurs, taches = appel => [tache(Number(appel.url.split('/').at(-1)))]) {
    const site = ouvrir({ compte: AMI, api: { 'GET /api/servers': serveurs, 'GET /api/servers/': serveurs, 'GET /api/bots': [], 'GET /api/scheduler/server/{}': taches } });
    await site.lire('App').navigateTo('hub');
    await site.horloge.avancer(500);
    return site;
}

test('accueil : les tâches d\'un serveur seulement consulté se lisent, sans bouton', async () => {
    const site = await accueil([fiche({ id: 3, access_level: 'view_only' }), fiche({ id: 4, name: 'Créatif', access_level: 'manage' })]);
    const zone = site.id('hub-scheduler');
    assert.ok(zone.textContent.includes('Survie'), zone.textContent);
    for (const geste of ['_toggleHubTask', '_deleteHubTask']) {
        assert.ok(!site.bouton(`${geste}(3)`, zone), `${geste} sur le serveur consulté`);
        assert.ok(site.bouton(`${geste}(4)`, zone), `${geste} sur le serveur géré`);
    }
    assert.deepEqual(site.id('hub-sched-target').querySelectorAll('option').map(o => o.getAttribute('value')), ['server_4']);
});

test('accueil : sans rien à gérer, pas de « Nouvelle tâche »', async () => {
    for (const taches of [[], [tache(3)]]) {
        const site = await accueil([fiche({ access_level: 'start' })], taches);
        assert.ok(!site.bouton('_toggleScheduleForm', site.id('hub-scheduler')));
    }
});
