'use strict';
/** Page « Serveurs » : elle s'affiche même si une lecture échoue, et chaque refus se voit. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir, refus } = require('./outils/site.js');
const { fiche, differee } = require('./outils/serveur.js');

const MOTIF = 'Motif donné par le serveur';
const JEUX = { games: [
    { id: 'minecraft', name: 'Minecraft', icon: '', default_port: 25565, default_memory_mb: 2048, version_env: 'VERSION', description: '' },
    { id: 'valheim', name: 'Valheim', icon: '', default_port: 2456, default_memory_mb: 4096, version_env: null, description: '' },
] };
async function ouvrirListe(api = {}, options = {}) {
    const site = ouvrir({ api: {
        'GET /api/servers/{}': fiche({ status: 'exited', ready: false }),
        'GET /api/servers/': [fiche({ status: 'exited', ready: false })], 'GET /api/servers/games': JEUX,
        'GET /api/servers/connection-info': { ip: '192.168.1.20' }, 'GET /api/servers/docker-status': { available: true }, ...api,
    }, ...options });
    await site.lire('App').navigateTo('game_server');
    await site.horloge.avancer(100);
    return site;
}

test('liste refusée : le motif et « Réessayer », puis la liste revient', async () => {
    const site = await ouvrirListe({ 'GET /api/servers/': refus(500, MOTIF) });
    assert.ok(site.id('server-list').textContent.includes(MOTIF));
    site.api['GET /api/servers/'] = [fiche()];
    site.id('server-list').querySelector('button').click();
    await site.horloge.avancer(100);
    assert.match(site.id('server-list').textContent, /Survie/);
    site.api['GET /api/servers/'] = refus(502, MOTIF);        // panne passagère : la dernière liste connue reste
    await site.horloge.avancer(6000);
    assert.match(site.id('server-list').textContent, /Survie/);
});

test('jeux, adresse ou état de Docker illisibles : la page s\'affiche quand même', async () => {
    const panne = refus(500, MOTIF);
    const site = await ouvrirListe({ 'GET /api/servers/games': panne, 'GET /api/servers/connection-info': panne, 'GET /api/servers/docker-status': panne });
    assert.match(site.id('server-list').textContent, /Survie/);
    assert.ok(site.id('docker-warning').classList.contains('hidden'), '« Docker absent » affiché alors qu\'on n\'en sait rien');
});

for (const [geste, methode, etat] of [['Démarrer', 'startServer', 'exited'], ['Arrêter', 'stopServer', 'running'], ['Redémarrer', 'restartServer', 'running']]) {
    test(`${geste} refusé : le motif s'affiche et le bouton revient`, async () => {
        const site = await ouvrirListe({ 'GET /api/servers/': [fiche({ status: etat })], 'POST /api/servers/{}/{}': refus(409, MOTIF) });
        site.bouton(methode).click();
        await site.horloge.avancer(100);
        assert.ok(site.toasts().some(t => t.includes(MOTIF)));
        assert.ok(site.bouton(methode), 'bouton perdu');
    });
}

test('démarrage dont le suivi échoue : le bouton revient au bout du délai', async () => {
    const site = await ouvrirListe({ 'POST /api/servers/{}/start': {} });
    site.bouton('startServer').click();
    await site.horloge.avancer(100);
    site.api['GET /api/servers/{}'] = refus(404, 'Serveur non trouvé');
    site.api['GET /api/servers/'] = [fiche({ status: 'exited' })];
    await site.horloge.avancer(130000);
    assert.ok(site.bouton('startServer'), 'le bouton reste « … » pour toujours');
    const avant = site.appels.filter(a => a.url === '/api/servers/3').length;
    await site.horloge.avancer(30000);
    assert.equal(site.appels.filter(a => a.url === '/api/servers/3').length, avant, 'le suivi continue');
});

test('création : une réponse illisible (délai dépassé) ou une coupure se voit, le formulaire reste', async () => {
    for (const reponse of [{ statut: 524, corps: '<html>timeout</html>' }, new Error('réseau')]) {
        const site = await ouvrirListe({ 'POST /api/servers/': reponse });
        site.bouton('showCreateModal').click();
        site.id('server-name').value = 'Nouveau';
        site.bouton('createServer').click();
        await site.horloge.avancer(100);
        assert.ok(site.id('create-error').classList.contains('show'), 'aucun message');
        assert.equal(site.id('server-name').value, 'Nouveau');
    }
});

test('bouton « Créer » : pour les rôles que le serveur autorise, et eux seuls', async () => {
    for (const [role, attendu] of [['moderator', true], ['developer', true], ['player', false], ['spectator', false]]) {
        const site = await ouvrirListe({}, { compte: { id: 5, username: 'x', role, is_admin: false } });
        assert.equal(!!site.bouton('showCreateModal'), attendu, role);
    }
});

test('un jeu sans choix de version ne propose pas les versions de Minecraft', async () => {
    const site = await ouvrirListe();
    const visible = () => site.id('version-group').style.display !== 'none';
    assert.ok(visible(), 'Minecraft');
    site.id('server-game-type').value = 'valheim';
    site.lire('GameServer').onGameChange();
    assert.ok(!visible(), 'Valheim');
    site.id('server-game-type').value = 'minecraft';
    site.lire('GameServer').onGameChange();
    assert.ok(visible(), 'retour à Minecraft');
});

test('page quittée pendant son chargement : elle ne s\'affiche pas après coup et ne travaille plus', async () => {
    for (const route of ['GET /api/servers/games', 'GET /api/servers/']) {
        const lente = differee();
        const site = ouvrir({ api: { 'GET /api/servers/games': JEUX, 'GET /api/servers/': [], [route]: () => lente.reponse() } });
        const App = site.lire('App');
        const avant = site.horloge.periodiques();
        App.navigateTo('game_server');
        await site.horloge.avancer(50);
        await App.navigateTo('settings');
        lente.rendre(route.endsWith('games') ? JEUX : []);
        await site.horloge.avancer(100);
        assert.ok(!site.id('server-list'), `${route} : la page a remplacé les réglages`);
        assert.ok(site.horloge.periodiques() <= avant, `${route} : la liste est encore relue toutes les 5 s`);
    }
});

test('en-tête : le nombre de jeux s\'accorde, dans les trois langues', async () => {
    for (const [langue, attendu] of [['fr', '2 jeux'], ['en', '2 games'], ['it', '2 giochi']]) {
        const site = await ouvrirListe({}, { langue });
        const titre = site.document.querySelector('.page-subtitle').textContent;
        assert.ok(titre.endsWith(attendu), titre);
    }
});

test('quitter la page arrête la relecture, et y revenir n\'en lance pas deux', async () => {
    const site = await ouvrirListe();
    const App = site.lire('App'), G = site.lire('GameServer');
    await App.navigateTo('settings');
    const repos = site.horloge.periodiques();
    // Deux arrivées pendant que la première charge encore
    const lente = differee();
    site.api['GET /api/servers/games'] = () => lente.reponse();
    App.navigateTo('game_server'); await site.horloge.avancer(20);
    App.navigateTo('settings'); await site.horloge.avancer(20);
    App.navigateTo('game_server'); await site.horloge.avancer(20);
    lente.rendre(JEUX);
    await site.horloge.avancer(100);
    assert.equal(site.horloge.periodiques(), repos + 1, 'plusieurs relectures en même temps');
    await App.navigateTo('settings');
    assert.equal(site.horloge.periodiques(), repos, 'la relecture continue après la page');
    // Une fenêtre refermée après coup ne la relance pas
    G.hideDeleteModal();
    assert.equal(site.horloge.periodiques(), repos, 'relancée hors de la page');
});
