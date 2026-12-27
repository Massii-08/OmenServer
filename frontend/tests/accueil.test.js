'use strict';
/** Accueil et suivi des travaux : l'état affiché est le vrai, une panne ne passe pas pour « rien ». */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir, refus } = require('./outils/site.js');
const { differee, fiche } = require('./outils/serveur.js');

const MOTIF = 'Motif donné par le serveur';
const RIEN = { found: false };
const TACHE = { id: 5, server_id: 3, bot_id: null, task_type: 'backup', interval_hours: null, schedule_time: '08:30', schedule_days: 'mon,fri', enabled: true };
const API = {
    'GET /api/servers': [fiche()], 'GET /api/servers/': [fiche()], 'GET /api/bots': [], 'GET /api/nodes': [], 'GET /api/nodes/': [],
    'GET /api/scheduler/server/{}': [TACHE], 'GET /api/monitoring/stats': refus(503, 'pas de mesure'), 'GET /api/diagnostic': { overall: 'ok', ok: 0, warnings: 0, criticals: 0, checks: [] },
    'GET /api/bots/yield/active': RIEN, 'GET /api/bots/scanner/active': RIEN, 'GET /api/bots/stocks/active': RIEN,
};
const dit = (site, motif) => site.toasts().some(t => t.includes(motif));
const lire = (site, cle) => site.lire('Lang').t(cle);

async function ouvrirAccueil(api = {}, options = {}) {
    const site = ouvrir({ api: { ...API, ...api }, ...options });
    site.lire('App').navigateTo('hub');
    await site.horloge.avancer(200);
    return site;
}

// ------------------------------------------------------------------ pastille des travaux en cours

const TRAVAUX = [['yield', 'yield.title'], ['scanner', 'scanner.title'], ['stocks', 'stocks.title']];
const pastille = site => site.document.querySelector('[data-view="bots"]').querySelector('.tab-badge')?.textContent || '';
const sonder = async site => { await site.lire('App')._pollBgJobs(); };
const travail = status => ({ found: true, job_id: 'j1', status });

for (const [type, titre] of TRAVAUX) {
    test(`${type} : la pastille part quand le travail finit, et la fin annoncée est la vraie`, async () => {
        for (const [fin, cle] of [['completed', 'bots.completed'], ['error', 'bots.error'], ['stopped', 'bots.stopped']]) {
            const site = ouvrir({ api: { ...API, [`GET /api/bots/${type}/active`]: travail('running') } });
            await sonder(site);
            assert.equal(pastille(site), '1');
            site.api[`GET /api/bots/${type}/active`] = travail(fin);
            await sonder(site);
            assert.equal(pastille(site), '', `${fin} : la pastille reste`);
            const annonces = site.toasts().filter(t => t.includes(lire(site, titre)));
            assert.equal(annonces.length, 1, JSON.stringify(site.toasts()));
            assert.ok(annonces[0].includes(lire(site, cle)), `${fin} annoncé « ${annonces[0]} »`);
            await sonder(site);
            assert.equal(site.toasts().filter(t => t.includes(lire(site, titre))).length, 1, 'annoncé une seule fois');
        }
    });
}

test('travail déjà fini à l\'arrivée : ni pastille, ni annonce', async () => {
    const site = ouvrir({ api: { ...API, 'GET /api/bots/yield/active': travail('completed') } });
    await sonder(site);
    assert.equal(pastille(site), '');
    assert.deepEqual([...site.toasts()], []);
});

test('sondage en panne : le travail n\'est pas annoncé « terminé », et son suivi reprend', async () => {
    const site = ouvrir({ api: { ...API, 'GET /api/bots/scanner/active': travail('running') } });
    await sonder(site);
    site.api['GET /api/bots/scanner/active'] = refus(502, 'redémarrage');
    await sonder(site);
    assert.equal(pastille(site), '1');
    assert.ok(!dit(site, lire(site, 'bots.completed')), JSON.stringify(site.toasts()));
    site.api['GET /api/bots/scanner/active'] = travail('completed');
    await sonder(site);
    assert.equal(pastille(site), '');
    assert.ok(dit(site, lire(site, 'bots.completed')));
});

test('réponse en retard : un ancien « en cours » ne revient pas après la fin', async () => {
    const lente = differee();
    const site = ouvrir({ api: { ...API, 'GET /api/bots/yield/active': travail('running') } });
    await sonder(site);
    site.api['GET /api/bots/yield/active'] = () => lente.reponse();
    const premier = site.lire('App')._pollBgJobs();
    site.api['GET /api/bots/yield/active'] = travail('completed');
    await sonder(site);
    lente.rendre(travail('running'));
    await premier;
    await sonder(site);
    assert.equal(site.toasts().filter(t => t.includes(lire(site, 'bots.completed'))).length, 1);
    assert.equal(pastille(site), '');
});

// ------------------------------------------------------------------ serveurs et tâches de l'accueil

test('état des serveurs : un mot de la langue, pas un nom de clé', async () => {
    for (const langue of ['fr', 'en', 'it']) {
        const site = await ouvrirAccueil({ 'GET /api/servers': [fiche({ status: 'running' }), fiche({ id: 4, status: 'stopped' })], 'GET /api/servers/': [fiche({ status: 'running' }), fiche({ id: 4, status: 'stopped' })] }, { langue });
        const texte = site.id('hub-servers-list').textContent;
        assert.ok(!texte.includes('gs.'), texte);
        assert.ok(texte.includes(lire(site, 'gs.online')) && texte.includes(lire(site, 'gs.offline')), texte);
    }
});

test('serveurs illisibles : le motif, pas « aucun serveur », dans la liste comme dans les tâches', async () => {
    const site = await ouvrirAccueil({ 'GET /api/servers': refus(500, MOTIF), 'GET /api/servers/': refus(500, MOTIF) });
    for (const zone of ['hub-servers-list', 'hub-scheduler']) {
        assert.ok(site.id(zone).textContent.includes(MOTIF), `${zone} : ${site.id(zone).textContent}`);
    }
    site.api['GET /api/servers'] = site.api['GET /api/servers/'] = [fiche()];
    site.id('hub-servers-list').querySelector('button').click();
    site.id('hub-scheduler').querySelector('button').click();
    await site.horloge.avancer(200);
    assert.ok(site.id('hub-servers-list').textContent.includes('Survie'));
    assert.ok(site.id('hub-scheduler').textContent.includes('08:30'));
});

test('bots interdits à ce compte : les tâches de ses serveurs s\'affichent quand même', async () => {
    const site = await ouvrirAccueil({ 'GET /api/bots': refus(403, MOTIF) });
    assert.ok(site.id('hub-scheduler').textContent.includes('08:30'), site.id('hub-scheduler').textContent);
});

for (const [action, route] of [['_toggleHubTask', 'POST /api/scheduler/{}/toggle'], ['_deleteHubTask', 'DELETE /api/scheduler/{}']]) {
    test(`${action} refusé : le motif s'affiche`, async () => {
        const site = await ouvrirAccueil({ [route]: refus(403, MOTIF) });
        site.bouton(action).click();
        await site.horloge.avancer(200);
        assert.ok(dit(site, MOTIF), JSON.stringify(site.toasts()));
    });
}

test('supprimer une tâche : la question parle de la tâche, pas d\'un serveur', async () => {
    const site = await ouvrirAccueil({ 'DELETE /api/scheduler/{}': {} });
    site.bouton('_deleteHubTask').click();
    await site.horloge.avancer(50);
    assert.deepEqual([...site.dialogues.messages], [lire(site, 'bots.delete_task_confirm')]);
});

test('heure fixe : les jours sont dans la langue, sur les trois écrans', async () => {
    for (const [langue, jours] of [['fr', 'Lun, Ven'], ['en', 'Mon, Fri'], ['it', 'Lun, Ven']]) {
        const site = await ouvrirAccueil({ 'GET /api/bots': [{ id: 2, name: 'Robot', bot_type: 'python', status: 'stopped', owner_id: 1 }], 'GET /api/scheduler/bot/{}': [{ ...TACHE, bot_id: 2, task_type: 'bot_start' }] }, { langue });
        assert.ok(site.id('hub-scheduler').textContent.includes(`08:30 (${jours})`), site.id('hub-scheduler').textContent);
        await site.lire('App').navigateTo('bots');
        await site.lire('BotsModule').showScheduler(2);
        assert.ok(site.contenu().textContent.includes(`08:30 (${jours})`), 'bots');
        site.api['GET /api/servers/{}'] = fiche();
        await site.lire('App').navigateTo('server_view', 3);
        site.lire('ServerView').switchTab('scheduler');
        await site.horloge.avancer(200);
        assert.ok(site.contenu().textContent.includes(`08:30 (${jours})`), 'serveur');
    }
});

// ------------------------------------------------------------------ arrêt d'urgence

test('arrêt d\'urgence : un serveur qui refuse de s\'arrêter est nommé, avec le motif', async () => {
    const site = await ouvrirAccueil({
        'GET /api/servers': [fiche({ status: 'running' }), fiche({ id: 4, name: 'Créatif', status: 'running' })], 'GET /api/servers/': [fiche({ status: 'running' }), fiche({ id: 4, name: 'Créatif', status: 'running' })],
        'POST /api/servers/{}/stop': appel => (appel.url.includes('/4/') ? refus(500, MOTIF) : { message: 'ok' }),
    });
    await site.lire('App').killAllServers();
    assert.ok(site.toasts().some(t => t.includes('Créatif') && t.includes(MOTIF)), JSON.stringify(site.toasts()));
    assert.ok(dit(site, lire(site, 'dashboard.kill_done').replace('{n}', 1)), JSON.stringify(site.toasts()));
});

test('arrêt d\'urgence : la question est dans la langue choisie', async () => {
    for (const langue of ['en', 'it']) {
        const site = await ouvrirAccueil({}, { langue, dialogues: { confirm: () => false } });
        await site.lire('App').killAllServers();
        assert.ok(site.dialogues.messages.length === 1 && !/serveurs de jeux/.test(site.dialogues.messages[0]), site.dialogues.messages[0]);
    }
});
