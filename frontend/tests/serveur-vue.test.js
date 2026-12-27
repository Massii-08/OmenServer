'use strict';
/** Page d'un serveur : rien d'un serveur ne reste sur la page d'un autre, et quitter la page arrête tout. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir, refus } = require('./outils/site.js');
const { fiche, differee, ouvrirServeur } = require('./outils/serveur.js');

const FICHES = plus => ({ 'GET /api/servers/{}': appel => fiche({ id: Number(appel.url.split('/')[3]), name: appel.url.endsWith('/3') ? 'Alpha' : 'Beta', ...plus }) });
const aller = async (site, id) => { await site.lire('App').navigateTo('server_view', id); await site.horloge.avancer(50); };
const V = site => site.lire('ServerView');
// Réponse réelle de GET /api/servers/{id}/stats (backend/monitoring/container_router.py)
const MESURE = { status: 'running', cpu_percent: 12.5, ram_used_mb: 1536, ram_limit_mb: 2560, ram_percent: 60, net_rx_mb: 3.25, net_tx_mb: 1.5 };

for (const [nom, reponse] of [['refusée', () => refus(500, 'Docker ne répond pas')], ['sans réponse', () => new Error('réseau')]]) {
    test(`fiche ${nom} : la page ne montre pas le serveur précédent, et propose de réessayer`, async () => {
        const site = await ouvrirServeur(null, FICHES());
        site.api['GET /api/servers/{}'] = reponse();
        await aller(site, 4);
        const texte = site.contenu().textContent;
        assert.ok(!texte.includes('Alpha'), 'le serveur précédent est encore affiché');
        assert.ok(!/Chargement/.test(texte), 'chargement sans fin');
        site.api['GET /api/servers/{}'] = fiche({ id: 4, name: 'Beta' });
        site.contenu().querySelector('button').click();
        await site.horloge.avancer(50);
        assert.match(site.contenu().textContent, /Beta/);
    });
}

test('fiche en retard : elle n\'écrase pas la page ouverte ensuite', async () => {
    const lente = differee();
    const site = await ouvrirServeur(null, { 'GET /api/servers/{}': appel => (appel.url.endsWith('/3') ? fiche({ id: 3, name: 'Alpha' }) : lente.reponse()) });
    const App = site.lire('App');
    App.navigateTo('server_view', 4);
    await site.horloge.avancer(10);
    await App.navigateTo('settings');
    lente.rendre(fiche({ id: 4, name: 'Beta' }));
    await site.horloge.avancer(50);
    assert.ok(!site.contenu().textContent.includes('Beta'), 'la page Réglages a été remplacée');
});

test('action refusée : le motif s\'affiche et le bouton revient', async () => {
    const site = await ouvrirServeur(null, { ...FICHES({ status: 'exited', ready: false }), 'POST /api/servers/{}/start': refus(409, 'Port déjà utilisé') });
    site.bouton("action('start')").click();
    await site.horloge.avancer(200);
    assert.ok(site.toasts().some(t => t.includes('Port déjà utilisé')), 'aucun message');
    assert.ok(site.bouton("action('start')"), 'le bouton Démarrer ne revient pas');
});

test('démarrage en cours, puis page quittée : plus aucune demande, aucun faux message', async () => {
    const site = await ouvrirServeur(null, FICHES({ status: 'exited', ready: false }));
    V(site).action('start');
    await site.horloge.avancer(1000);
    await site.lire('App').navigateTo('settings');
    await site.horloge.avancer(1000);
    const avant = site.appels.filter(a => a.url.startsWith('/api/servers')).length;
    await site.horloge.avancer(200000);
    assert.equal(site.appels.filter(a => a.url.startsWith('/api/servers')).length, avant);
    assert.deepEqual(site.toasts(), []);
});

test('démarrage en cours sur un serveur : la page d\'un autre n\'est pas « en démarrage »', async () => {
    const site = await ouvrirServeur(null, FICHES());
    V(site).action('restart');
    await site.horloge.avancer(100);
    await aller(site, 4);
    assert.ok(site.bouton("action('stop')"), 'les boutons du second serveur sont bloqués');
});

test('fin d\'un redémarrage : le fichier en cours de modification reste ouvert', async () => {
    const site = await ouvrirServeur('files', { ...FICHES(), 'GET /api/servers/{}/files': { files: [] }, 'GET /api/servers/{}/files/content': { filename: 'a.txt', content: 'a' } });
    V(site).action('restart');
    await site.lire('SvFiles')._openFile('/a.txt');
    site.id('sv-file-editor').value = 'texte en cours';
    await site.horloge.avancer(8500);
    assert.equal(site.id('sv-file-editor')?.value, 'texte en cours');
    assert.ok(site.toasts().length, 'la fin du redémarrage n\'est pas annoncée');
    assert.ok(site.bouton("action('stop')"), 'les boutons ne sont pas revenus');
});

test('modpack choisi puis abandonné : jamais installé, ni ici ni sur un autre serveur', async () => {
    const site = await ouvrirServeur('version', { ...FICHES({ server_type: 'FABRIC' }), 'GET /api/mods/{}/files': { files: [{ id: 5, name: 'pack', game_versions: [] }] } });
    const choisir = async () => { await V(site)._selectVerModpack(1, 'Pack', '', 'https://www.curseforge.com/pack'); V(site)._pickVerModpackFile('5', 'pack', '1.20'); };
    const appliquer = async () => { V(site).switchTab('version'); site.bouton('_changeVersion').click(); await site.horloge.avancer(100); };
    await choisir();
    V(site).switchTab('dashboard');
    await appliquer();
    await choisir();
    await aller(site, 4);
    await appliquer();
    assert.deepEqual(site.ecritures().map(e => [e.url, e.corps.cf_page_url, e.corps.cf_file_id]), [['/api/servers/3/version', undefined, undefined], ['/api/servers/4/version', undefined, undefined]]);
});

test('de Paper à Fabric : la recherche passe des plugins aux mods', async () => {
    const site = await ouvrirServeur(null, { 'GET /api/servers/{}': appel => fiche({ id: Number(appel.url.split('/')[3]), server_type: appel.url.endsWith('/3') ? 'PAPER' : 'FABRIC' }) });
    V(site).switchTab('mods');
    assert.ok(site.id('sv-plugin-q'));
    await aller(site, 4);
    V(site).switchTab('mods');
    assert.ok(site.id('sv-mods-q'), 'la page propose encore des plugins');
});

test('version « LATEST » : le numéro trouvé pour un serveur ne s\'affiche pas sur un autre', async () => {
    const site = await ouvrirServeur(null, { ...FICHES({ version: 'LATEST' }), 'GET /api/servers/{}/logs': appel => ({ logs: appel.url.includes('/3/') ? 'Starting minecraft server version 1.20.1' : '' }) });
    await site.horloge.avancer(200);
    assert.match(site.contenu().textContent, /1\.20\.1/);
    await aller(site, 4);
    await site.horloge.avancer(200);
    assert.ok(!site.contenu().textContent.includes('1.20.1'), 'la version du premier serveur est affichée');
});

test('onglet Console quitté aussitôt : aucune connexion n\'est ouverte derrière', async () => {
    const site = await ouvrirServeur(null, FICHES());
    V(site).switchTab('console');
    await site.lire('App').navigateTo('settings');
    await site.horloge.avancer(500);
    assert.equal(site.prises.filter(p => p.readyState < 2).length, 0);
});

test('onglet Surveillance quitté : la lecture périodique s\'arrête', async () => {
    const site = await ouvrirServeur(null, { ...FICHES(), 'GET /api/servers/{}/stats': MESURE });
    await site.horloge.avancer(500);
    for (const quitter of [() => V(site).switchTab('history'), () => site.lire('App').navigateTo('settings')]) {
        const avant = site.horloge.periodiques();
        V(site).switchTab('monitoring');
        await quitter();                              // avant même le premier tracé
        await site.horloge.avancer(1000);
        assert.ok(site.horloge.periodiques() <= avant, 'la minuterie tourne encore');
        await aller(site, 3);
        V(site).switchTab('monitoring');
        await site.horloge.avancer(1000);
        await quitter();
        await site.horloge.avancer(1000);
        assert.ok(site.horloge.periodiques() <= avant, 'la minuterie tourne encore');
        await aller(site, 3);
    }
});

test('page ouverte depuis le tableau de bord : l\'adresse de connexion est la vraie', async () => {
    const site = await ouvrirServeur(null, { ...FICHES(), 'GET /api/servers/connection-info': { ip: '192.168.1.20' }, 'GET /api/servers/games': { games: [{ id: 'minecraft', name: 'Minecraft', icon: '' }] } });
    assert.match(site.contenu().textContent, /192\.168\.1\.20:25565/);
});

test('tableau de bord : processeur, mémoire et réseau du serveur s\'affichent', async () => {
    const site = await ouvrirServeur(null, { ...FICHES(), 'GET /api/servers/{}/stats': MESURE });
    await site.horloge.avancer(300);
    const texte = site.id('sv-dash-docker').textContent;
    assert.match(texte, /12\.5%/);
    assert.match(texte, /1536 Mo/);
    assert.match(texte, /1\.5 Mo.*3\.[23] Mo/s);
    assert.match(site.id('sv-dash-docker').innerHTML, /width:60%/);
});

test('surveillance : les quatre courbes se tracent, à la couleur du thème', async () => {
    const site = await ouvrirServeur(null, { ...FICHES(), 'GET /api/servers/{}/stats': MESURE });
    V(site).switchTab('monitoring');
    await site.horloge.avancer(10000);
    for (const c of ['cpu', 'ram', 'rx', 'tx']) {
        assert.ok(site.id(`sv-mon-${c}-chart`).appels.some(a => a[0] === 'bezierCurveTo'), `${c} : aucune courbe`);
    }
    assert.equal(site.id('sv-mon-cpu-chart').getContext('2d').fillStyle, '#60A5FA');   // --info, thème sombre
});

test('surveillance : graduations toutes différentes, entières, et heures qui ne se chevauchent pas', async () => {
    let total = 0;
    for (const pas of [0.004, 1.7, 40]) {
        const site = await ouvrirServeur(null, { ...FICHES(), 'GET /api/servers/{}/stats': () => ({ ...MESURE, net_rx_mb: total += pas }) });
        V(site).switchTab('monitoring');
        await site.horloge.avancer(24000);
        const dessin = site.id('sv-mon-rx-chart').appels;
        const textes = dessin.slice(dessin.findLastIndex(a => a[0] === 'fillRect')).filter(a => a[0] === 'fillText');      // le dernier tracé
        const graduations = textes.slice(0, 5), heures = textes.slice(5).filter(t => /\d\d:\d\d/.test(t[1])).map(t => t[2]);
        assert.equal(new Set(graduations.map(t => t[1])).size, 5, JSON.stringify(graduations.map(t => t[1])));
        for (const [, texte, x] of graduations) assert.ok(x - texte.length * 6 >= 0, `« ${texte} » est coupé (${pas} Mo par mesure)`);     // 6 px par caractère
        assert.ok(heures.length >= 1 && heures.every((x, i) => i === 0 || x - heures[i - 1] >= 50), JSON.stringify(heures));
    }
});

test('fin d\'un arrêt : le formulaire de suppression ouvert entre-temps reste là', async () => {
    const site = await ouvrirServeur(null, FICHES());
    V(site).action('stop');
    site.api['GET /api/servers/{}'] = fiche({ status: 'exited' });
    V(site)._deleteServerPrompt();
    site.id('sv-delete-input').value = 'Alph';
    await site.horloge.avancer(6000);
    assert.equal(site.id('sv-delete-input')?.value, 'Alph');
});

test('console : le signal de présence du serveur ne s\'écrit pas, et la fin d\'un redémarrage la rouvre', async () => {
    const site = await ouvrirServeur('console', FICHES());
    const prise = site.prises.at(-1);
    prise.onopen();
    prise.onmessage({ data: '{"type":"log","data":"Bonjour"}' });
    prise.onmessage({ data: '{"type":"ping"}' });
    assert.match(site.id('sv-console-logs').textContent, /Bonjour/);
    assert.ok(!site.id('sv-console-logs').textContent.includes('ping'));
    V(site).action('restart');
    await site.horloge.avancer(9000);
    assert.ok(site.prises.length > 1, 'la console reste sur un flux terminé');
});

test('sauvegardes en retard : la liste d\'un serveur ne s\'affiche pas sur un autre', async () => {
    let lente;
    const site = await ouvrirServeur(null, { ...FICHES(), 'GET /api/servers/{}/backups': appel => (appel.url.includes('/3/') ? lente.reponse() : { manual: [], auto: [] }), 'GET /api/scheduler/server/{}': appel => (appel.url.endsWith('/3') ? lente.reponse() : []) });
    for (const onglet of ['backups', 'scheduler']) {
        lente = differee();
        await aller(site, 3);
        V(site).switchTab(onglet);
        await site.horloge.avancer(60);
        await aller(site, 4);
        V(site).switchTab(onglet);
        await site.horloge.avancer(60);
        const avant = site.contenu().textContent;
        lente.rendre(onglet === 'backups' ? { manual: [{ id: 'alpha_1_2', size_mb: 1 }], auto: [] } : [{ id: 1, task_type: 'backup', interval_hours: 6, enabled: true }]);
        await site.horloge.avancer(60);
        assert.equal(site.contenu().textContent, avant, onglet);
    }
});

test('changer de version : pendant la demande, un second clic n\'en envoie pas une autre', async () => {
    const lente = differee();
    const site = await ouvrirServeur('version', { ...FICHES(), 'PUT /api/servers/{}/version': () => lente.reponse() });
    site.bouton('_changeVersion').click();
    await site.horloge.avancer(10);
    site.bouton('_changeVersion').click();
    await site.horloge.avancer(10);
    assert.equal(site.ecritures().length, 1);
    lente.rendre({ message: 'fait' });
    await site.horloge.avancer(10);
    await site.lire('App').navigateTo('settings');
    await site.horloge.avancer(2000);              // le retour prévu sur l'onglet Version ne dérange plus la page ouverte
    assert.ok(!site.id('sv-ver-type'));
});

for (const act of ['start', 'stop', 'restart']) {
    test(`${act} : la demande n'atteint pas le serveur, on ne dit pas que c'est fait`, async () => {
        const site = await ouvrirServeur(null, { ...FICHES(act === 'start' ? { status: 'exited', ready: false } : {}), [`POST /api/servers/{}/${act}`]: new Error('réseau coupé') });
        site.bouton(`action('${act}')`).click();
        const lus = new Set();   // un message s'efface après quelques secondes
        for (let s = 0; s < 200; s++) { await site.horloge.avancer(1000); site.toasts().forEach(t => lus.add(t)); }
        assert.deepEqual([...lus], [site.lire('Lang').t('common.error')]);
        assert.ok(site.bouton(`action('${act}')`), 'le bouton ne revient pas');
    });
}
