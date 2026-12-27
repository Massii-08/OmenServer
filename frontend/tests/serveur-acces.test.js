'use strict';
/** Onglets « Accès » et « Joueurs » d'un serveur : identifiants exacts, boutons lisibles, refus visibles. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { refus } = require('./outils/site.js');
const { differee, ouvrirServeur } = require('./outils/serveur.js');

const MOTIF = 'Motif donné par le serveur';
const SFTP = { host: '10.0.0.7', port: 2299, username: 'mc_3', password: 'mot-secret', directory: '/data', winscp_url: 'sftp://mc_3@10.0.0.7:2299/' };
const PORTS = { ports: [{ host_port: 25565, protocol: 'tcp', is_main: true }, { host_port: 8100, protocol: 'tcp', is_main: false }], server_ip: '10.0.0.7', main_port: 25565 };
const API = { 'GET /api/servers/{}/sftp-info': SFTP, 'GET /api/servers/{}/ports': PORTS };

test('mot de passe SFTP : les boutons Afficher et Copier ont un nom et font ce qu\'ils disent', async () => {
    const site = await ouvrirServeur('access', API);
    const boutons = site.id('sv-sftp-pw').parentNode.querySelectorAll('button');
    assert.equal(boutons.length, 2);
    assert.ok(boutons.every(b => b.textContent.trim()), 'bouton sans texte');
    assert.ok(!site.contenu().textContent.includes('mot-secret'), 'visible sans qu\'on le demande');
    boutons[0].click();
    assert.match(site.id('sv-sftp-pw').textContent, /mot-secret/);
    boutons[0].click();
    assert.ok(!site.contenu().textContent.includes('mot-secret'));
    boutons[1].click();
    assert.equal(site.presse.at(-1), 'mot-secret');
    assert.ok(boutons[1].textContent.trim(), 'le bouton Copier perd son nom');
});

test('« Copier les identifiants » copie ceux qui sont affichés', async () => {
    const site = await ouvrirServeur('access', API);
    site.bouton('_copyAll').click();
    for (const valeur of ['10.0.0.7', '2299', 'mc_3', 'mot-secret']) assert.ok(site.presse.at(-1).includes(valeur), valeur);
});

test('mot de passe SFTP : la réponse d\'un serveur quitté ne remplace pas celui de l\'écran', async () => {
    const lente = differee();
    const site = await ouvrirServeur('access', { ...API, 'GET /api/servers/{}/sftp-info': a => (a.url.includes('/3/') ? lente.reponse() : { ...SFTP, username: 'mc_4', password: 'secret-du-4' }) });
    await site.horloge.avancer(300);
    await site.lire('App').navigateTo('server_view', 4);
    await site.horloge.avancer(100);
    site.lire('ServerView').switchTab('access');
    await site.horloge.avancer(300);
    lente.rendre(SFTP);
    await site.horloge.avancer(50);
    assert.match(site.id('sv-sftp-section').textContent, /mc_4/);
    const [afficher, copier] = site.id('sv-sftp-pw').parentNode.querySelectorAll('button');
    copier.click();
    site.bouton('_copyAll').click();
    assert.equal(site.presse.at(-2), 'secret-du-4');
    assert.ok(site.presse.at(-1).includes('mc_4') && site.presse.at(-1).includes('secret-du-4'), site.presse.at(-1));
    afficher.click();
    assert.equal(site.id('sv-sftp-pw').textContent, 'secret-du-4');
});

test('accès : chaque refus se voit', async () => {
    const site = await ouvrirServeur('access', { ...API, 'GET /api/servers/{}/sftp-info': refus(500, MOTIF), 'DELETE /api/servers/{}/ports/{}': refus(409, MOTIF), 'POST /api/servers/{}/ports': { statut: 504, corps: '<html>' } });
    assert.ok(site.id('sv-sftp-section').textContent.includes(MOTIF), 'SFTP');
    site.bouton('_removePort').click();
    await site.horloge.avancer(50);
    assert.ok(site.toasts().some(t => t.includes(MOTIF)), 'retrait d\'un port');
    site.id('sv-acc-host-port').value = '8200';
    site.id('sv-acc-cont-port').value = '8200';
    site.bouton('_addPort').click();
    await site.horloge.avancer(50);
    assert.equal(site.id('sv-acc-msg').textContent, site.lire('Lang').t('common.error'));
    site.api['GET /api/servers/{}/ports'] = refus(500, MOTIF);
    site.lire('ServerView').switchTab('access');
    await site.horloge.avancer(100);
    assert.ok(site.id('sv-acc-ports').textContent.includes(MOTIF), 'ports');
});

test('joueurs : ajouter ou retirer, réussite et refus se voient', async () => {
    const route = '/api/servers/{}/players/{}';
    const site = await ouvrirServeur('players', { [`GET ${route}`]: { players: [{ name: 'Steve', level: 4 }] }, [`POST ${route}`]: {}, [`DELETE ${route}/{}`]: refus(500, MOTIF) });
    site.id('sv-pl-name').value = 'Alex';
    site.bouton('SvPlayers._add').click();
    await site.horloge.avancer(50);
    assert.ok((site.contenu().textContent + site.toasts().join()).includes(`Alex ${site.lire('Lang').t('sv.pl.added')}`), 'ajout sans confirmation');
    site.bouton('_remove').click();
    await site.horloge.avancer(50);
    assert.ok(site.toasts().some(t => t.includes(MOTIF)), 'refus muet');
    site.api[`GET ${route}`] = refus(500, MOTIF);
    site.lire('SvPlayers').switchSub('banned');
    await site.horloge.avancer(50);
    assert.ok(site.id('sv-pl-content').textContent.includes(MOTIF), 'liste en panne');
});

test('joueurs : la liste des opérateurs, arrivée en retard, ne s\'affiche pas sous « Bannis »', async () => {
    const lente = differee();
    const site = await ouvrirServeur('players', { 'GET /api/servers/{}/players/ops': () => lente.reponse(), 'GET /api/servers/{}/players/banned': { players: [{ name: 'Griefer', reason: 'x' }] } });
    site.lire('SvPlayers').switchSub('banned');
    await site.horloge.avancer(50);
    lente.rendre({ players: [{ name: 'Steve', level: 4 }] });
    await site.horloge.avancer(50);
    const texte = site.id('sv-pl-content').textContent;
    assert.match(texte, /Griefer/);
    assert.ok(!texte.includes('Steve'));
});
