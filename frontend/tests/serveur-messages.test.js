'use strict';
/** Page d'un serveur : chaque action dit à l'écran si elle a réussi, ou pourquoi elle est refusée. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { refus } = require('./outils/site.js');
const { differee, ouvrirServeur } = require('./outils/serveur.js');

const MOTIF = 'Motif donné par le serveur';
const API = {
    'GET /api/servers/{}/backups': { manual: [{ id: 'b_1_2', filename: 'b_1_2.tar.gz', backup_type: 'manual', size_mb: 1, created_at: '' }], auto: [] },
    'GET /api/scheduler/server/{}': [{ id: 7, task_type: 'backup', interval_hours: 6, enabled: true }],
    'GET /api/servers/{}/worlds': { worlds: [{ name: 'world', size: '1M' }], seed: '1' },
    'GET /api/plugins/server/{}': { plugins: [{ filename: 'a.jar', size_mb: 1 }] },
    'GET /api/plugins/{}/versions': { versions: [{ name: '1.0', filename: 'p.jar', download_url: 'https://cdn.modrinth.com/p.jar', loaders: [], game_versions: [], size_mb: 1 }] },
    'GET /api/mods/{}/files': { files: [{ id: 5, name: 'm.jar', download_url: 'https://edge.forgecdn.net/m.jar', size_mb: 1, game_versions: [] }] },
    'GET /api/mods/datapacks/{}': { datapacks: [{ filename: 'd.zip', size_mb: 1 }] },
    'GET /api/mods/steam/item/{}': { id: '99', title: 'Mod Steam', url: 'https://steamcommunity.com/x', tags: [], subscriptions: 1 },
};
const champ = (site, id, valeur) => { const e = site.id(id); if (e) e.value = valeur; };
const V = site => site.lire('ServerView');

// [action, onglet, route d'écriture, geste, une réussite se voit aussi]
const ACTIONS = [
    ['créer une sauvegarde', 'backups', 'POST /api/servers/{}/backup', s => s.bouton('_createBackup').click()],
    ['renommer une sauvegarde', 'backups', 'PUT /api/servers/{}/backups/{}', s => s.bouton('_renameBackup').click()],
    ['restaurer une sauvegarde', 'backups', 'POST /api/servers/{}/restore/{}', s => s.bouton('_restoreBackup').click()],
    ['supprimer une sauvegarde', 'backups', 'DELETE /api/servers/{}/backups/{}', s => { s.bouton('_confirmDeleteBackup').click(); s.bouton('_deleteBackup').click(); }],
    ['changer de version', 'version', 'PUT /api/servers/{}/version', s => s.bouton('_changeVersion').click()],
    ['créer la base de données', 'database', 'POST /api/servers/{}/database', s => s.bouton('_createDB').click()],
    ['réinitialiser un monde', 'worlds', 'DELETE /api/servers/{}/worlds/{}', s => s.bouton('_resetWorld').click()],
    ['enregistrer les notifications', 'notifications', 'PUT /api/notifications/settings', s => s.bouton('_saveNotifSettings').click()],
    ['tester les notifications', 'notifications', 'POST /api/notifications/test', s => s.bouton('_testNotif').click()],
    ['installer un plugin', 'mods', 'POST /api/plugins/install', async s => { await V(s)._showPluginVersions('p1', 'Plugin'); s.bouton('_installPlugin').click(); }],
    ['installer un mod', 'mods', 'POST /api/mods/install', async s => { V(s)._modMode = 'mods'; V(s).switchTab('mods'); await V(s)._showModFiles(1, 'Mod'); s.bouton('_installMod').click(); }, { fiche: { server_type: 'FABRIC' } }],
    ['installer un datapack', 'datapacks', 'POST /api/mods/datapacks/install', async s => { await V(s)._showDpFiles(1, 'Datapack'); s.bouton('_installDatapack').click(); }],
    ['installer un mod Steam', 'workshop', 'POST /api/mods/steam/install', async s => { champ(s, 'sv-workshop-url', '99'); await V(s)._fetchWorkshopItem(); s.bouton('_installWorkshopMod').click(); }, { fiche: { steam_app_id: 1 } }],
];
// Leur réussite se voit d'elle-même (la liste change) : seul le refus doit être dit.
const SILENCE_SI_REUSSI = [
    ['retirer un plugin', 'mods', 'DELETE /api/plugins/server/{}/{}', async s => { V(s)._modMode = 'installed'; V(s).switchTab('mods'); await s.horloge.avancer(100); s.bouton('_removePlugin').click(); }],
    ['retirer un datapack', 'datapacks', 'DELETE /api/mods/datapacks/{}/{}', async s => { V(s)._dpMode = 'installed'; V(s).switchTab('datapacks'); await s.horloge.avancer(100); s.bouton('_removeDatapack').click(); }],
    ['ajouter une tâche', 'scheduler', 'POST /api/scheduler/', s => s.bouton('_createTask').click()],
    ['mettre une tâche en pause', 'scheduler', 'POST /api/scheduler/{}/toggle', s => s.bouton('_toggleTask').click()],
    ['supprimer une tâche', 'scheduler', 'DELETE /api/scheduler/{}', s => s.bouton('_deleteTask').click()],
];

/** Ce que l'utilisateur a pu lire pendant l'action : la page à chaque étape, et les notifications. */
async function jouer([, onglet, route, geste, options], reponse) {
    const site = await ouvrirServeur(onglet, { ...API, [route]: reponse }, { fiche: { server_type: 'PAPER' }, dialogues: { prompt: () => 'nouveau', confirm: () => true }, ...options });
    await geste(site);
    await site.horloge.avancer(100);
    return { site, lu: site.contenu().textContent + ' | ' + site.toasts().join(' | ') };
}

for (const action of [...ACTIONS, ...SILENCE_SI_REUSSI]) {
    test(`${action[0]} : le motif d'un refus s'affiche`, async () => {
        const { site, lu } = await jouer(action, refus(400, MOTIF));
        assert.equal(site.ecritures().length, 1, 'aucune demande envoyée');
        assert.ok(lu.includes(MOTIF), 'le motif ne se voit nulle part');
    });
}

const REUSSITES = {
    'créer une sauvegarde': 'sv.bk.created', 'renommer une sauvegarde': 'sv.bk.renamed', 'restaurer une sauvegarde': 'sv.bk.restored', 'supprimer une sauvegarde': 'sv.bk.deleted',
    'créer la base de données': 'sv.db.created', 'réinitialiser un monde': 'sv.db.deleted', 'enregistrer les notifications': 'sv.notif.saved', 'tester les notifications': 'sv.notif.tested',
    'installer un plugin': 'sv.mod.installed_restart', 'installer un mod': 'sv.mod.installed_restart', 'installer un datapack': 'sv.mod.installed_restart', 'installer un mod Steam': 'sv.workshop.installed',
};
for (const action of ACTIONS.filter(a => a[0] !== 'changer de version')) {
    test(`${action[0]} : la réussite s'affiche`, async () => {
        const { site, lu } = await jouer(action, {});
        const attendu = site.lire('Lang').t(REUSSITES[action[0]]);
        assert.ok(lu.includes(attendu), `« ${attendu} » ne se voit nulle part`);
    });
}

test('changer de version : les dossiers gardés s\'affichent', async () => {
    const { lu } = await jouer(ACTIONS.find(a => a[0] === 'changer de version'), { message: 'Version changée', kept_volumes: ['/data'] });
    assert.match(lu, /Version changée.*\/data/s);
});

test('supprimer la base de données : refus puis réussite s\'affichent', async () => {
    for (const [reponse, attendu] of [[refus(400, MOTIF), MOTIF], [{}, 'sv.db.deleted']]) {
        const site = await ouvrirServeur('database', { ...API, 'GET /api/servers/{}/database': { exists: true, status: 'running', container_name: 'c', host: 'h', port: 1 }, 'DELETE /api/servers/{}/database': reponse });
        site.bouton('_deleteDB').click();
        await site.horloge.avancer(100);
        const texte = attendu.startsWith('sv.') ? site.lire('Lang').t(attendu) : attendu;
        assert.ok(site.contenu().textContent.includes(texte), `« ${texte} » ne se voit nulle part`);
    }
});

test('listes en panne : « erreur », jamais « rien d\'installé »', async () => {
    const site = await ouvrirServeur('mods', { ...API, 'GET /api/plugins/server/{}': refus(500, MOTIF), 'GET /api/mods/datapacks/{}': refus(500, MOTIF), 'GET /api/scheduler/server/{}': refus(500, MOTIF) }, { fiche: { server_type: 'PAPER' } });
    for (const [onglet, mode] of [['mods', '_modMode'], ['datapacks', '_dpMode'], ['scheduler', null]]) {
        if (mode) V(site)[mode] = 'installed';
        V(site).switchTab(onglet);
        await site.horloge.avancer(100);
        assert.ok(site.contenu().textContent.includes(MOTIF), `${onglet} : le motif ne se voit pas`);
    }
});

for (const [nom, onglet, route, zone, contenu] of [
    ['base de données', 'database', 'GET /api/servers/{}/database', 'sv-db-content', { exists: false }],
    ['mondes', 'worlds', 'GET /api/servers/{}/worlds', 'sv-worlds-content', { worlds: [{ name: 'world', size: '1M' }], seed: '1' }],
]) {
    test(`${nom} illisible : le motif et « Réessayer », puis le contenu revient`, async () => {
        const site = await ouvrirServeur(onglet, { ...API, [route]: refus(500, MOTIF) });
        assert.ok(site.id(zone).textContent.includes(MOTIF), site.id(zone).textContent);
        site.api[route] = contenu;
        site.bouton('ServerView._load', site.id(zone)).click();
        await site.horloge.avancer(50);
        assert.ok(!site.id(zone).textContent.includes(MOTIF));
    });
}

test('fichiers d\'un mod illisibles : le motif s\'affiche', async () => {
    const site = await ouvrirServeur('mods', { ...API, 'GET /api/mods/{}/files': refus(500, MOTIF) }, { fiche: { server_type: 'FABRIC' } });
    await V(site)._showModFiles(1, 'Mod');
    assert.ok(site.contenu().textContent.includes(MOTIF));
});

test('serveur à mods : « Installés » liste et retire les mods, pas les plugins', async () => {
    const site = await ouvrirServeur('mods', { ...API, 'GET /api/mods/server/{}': { mods: [{ filename: 'sodium.jar', size_mb: 1 }] } }, { fiche: { server_type: 'FABRIC' } });
    V(site)._modMode = 'installed';
    V(site).switchTab('mods');
    await site.horloge.avancer(100);
    assert.match(site.contenu().textContent, /sodium\.jar/);
    site.bouton('_removePlugin').click();
    await site.horloge.avancer(100);
    assert.deepEqual(site.ecritures().map(e => `${e.methode} ${e.url}`), ['DELETE /api/mods/server/3/sodium.jar']);
});

test('réglages de notification illisibles : pas de formulaire vide à enregistrer par-dessus', async () => {
    const site = await ouvrirServeur('notifications', { ...API, 'GET /api/notifications/settings': refus(500, MOTIF) });
    assert.ok(site.contenu().textContent.includes(MOTIF));
    assert.ok(!site.id('sv-notif-webhook'), 'le formulaire est affiché');
});

test('réglages de notification : rien à enregistrer avant de les avoir lus, puis tout ce qu\'ils valent', async () => {
    const lente = differee();
    const LUS = { discord_webhook_url: 'https://discord.test/abc', notify_server_start: false, notify_server_stop: true, notify_server_crash: false, notify_backup_created: true, notify_player_join: true, notify_player_leave: false };
    const site = await ouvrirServeur('notifications', { ...API, 'GET /api/notifications/settings': lente.reponse });
    assert.ok(!site.bouton('_saveNotifSettings'), 'le formulaire est là avant ses valeurs');
    lente.rendre(LUS);
    await site.horloge.avancer(50);
    site.bouton('_saveNotifSettings').click();
    await site.horloge.avancer(50);
    assert.deepEqual(site.ecritures().map(e => e.corps), [LUS]);
});

test('notifications Discord : l\'onglet n\'est montré qu\'à un administrateur, seul à pouvoir les régler', async () => {
    const onglet = site => site.contenu().querySelectorAll('.sv-tab').some(a => a.textContent.includes(site.lire('Lang').t('sv.notifications')));
    assert.ok(onglet(await ouvrirServeur(null, API)), 'administrateur');
    const ami = { id: 9, username: 'ami', role: 'player', is_admin: false, allowed_modules: null };
    assert.ok(!onglet(await ouvrirServeur(null, API, { compte: ami })), 'propriétaire du serveur');
});

for (const [nom, reponse] of [['réussie', { message: 'ok' }], ['ratée', refus(500, MOTIF)]]) {
    test(`restauration ${nom} : la perte est annoncée avant, et la liste est relue après`, async () => {
        const questions = [], SAUVEGARDE = { id: 'monde_20261226_010000', created_at: '2026-12-26 01:00', size_mb: 12, backup_type: 'manual' };
        const site = await ouvrirServeur('backups', { ...API, 'GET /api/servers/{}/backups': { manual: [SAUVEGARDE], auto: [] }, 'POST /api/servers/{}/restore/{}': reponse }, { dialogues: { confirm: q => { questions.push(q); return true; } } });
        const lectures = () => site.appels.filter(a => a.methode === 'GET' && a.url.endsWith('/backups')).length;
        const avant = lectures();
        site.bouton('_restoreBackup').click();
        await site.horloge.avancer(100);
        assert.match(questions.join(), /sera perdu/);
        assert.equal(lectures(), avant + 1);
        assert.ok(site.id('sv-backup-msg').textContent.trim(), 'le résultat est effacé');
    });
}
