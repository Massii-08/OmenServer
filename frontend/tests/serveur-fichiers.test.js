'use strict';
/** Onglet Fichiers d'un serveur : rien n'est écrasé sans le dire, chaque refus se voit, chaque geste vise le bon dossier. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { refus } = require('./outils/site.js');
const { ouvrirServeur, differee } = require('./outils/serveur.js');

const DOSSIER = { files: [
    { name: 'plugins', is_dir: true, size: 0, modified: '2026-12-01 10:00' },
    { name: 'ops.json', is_dir: false, size: 3, modified: '2026-12-01 10:00' },
    { name: 'motd.txt', is_dir: false, size: 3, modified: '2026-12-01 10:00' },
], path: '/' };
const ouvrirFichiers = (api, options) => ouvrirServeur('files', { 'GET /api/servers/{}/files': DOSSIER, ...api }, options);

test('nouveau fichier au nom déjà pris : rien n\'est écrit, et on le dit', async () => {
    const site = await ouvrirFichiers({}, { dialogues: { prompt: () => 'ops.json' } });
    await site.lire('SvFiles')._promptNewFile();
    await site.horloge.avancer(50);
    assert.deepEqual(site.ecritures().map(e => e.corps), []);
    assert.ok(site.toasts().some(t => t.includes('ops.json')), 'aucun message');
});

test('renommer vers un nom déjà pris : rien n\'est écrasé, et on le dit', async () => {
    const site = await ouvrirFichiers({}, { dialogues: { prompt: () => 'ops.json' } });
    await site.lire('SvFiles')._rename('/motd.txt', 'motd.txt');
    await site.horloge.avancer(50);
    assert.deepEqual(site.ecritures().map(e => e.corps), []);
    assert.ok(site.toasts().some(t => t.includes('ops.json')), 'aucun message');
});

for (const [nom, route, agir] of [
    ['supprimer', 'DELETE /api/servers/{}/files', F => F._delete('/motd.txt')],
    ['renommer', 'POST /api/servers/{}/files/rename', F => F._rename('/motd.txt', 'motd.txt')],
    ['nouveau dossier', 'POST /api/servers/{}/files/mkdir', F => F._promptMkdir()],
    ['nouveau fichier', 'PUT /api/servers/{}/files/content', F => F._promptNewFile()],
]) test(`${nom} : un refus se voit`, async () => {
    const site = await ouvrirFichiers({ [route]: refus(400, 'Caractères interdits dans le chemin') }, { dialogues: { prompt: () => 'autre' } });
    await agir(site.lire('SvFiles'));
    await site.horloge.avancer(50);
    assert.ok(site.toasts().some(t => t.includes('Caractères interdits')), 'aucun message');
});

test('enregistrer sans rien changer rend le fichier à l\'identique', async () => {
    const contenu = '\n# <b>&lt;titre&gt;</b>\nmotd=a & b\n\n';
    const site = await ouvrirFichiers({ 'GET /api/servers/{}/files/content': { path: '/motd.txt', filename: 'motd.txt', content: contenu } });
    await site.lire('SvFiles')._openFile('/motd.txt');
    site.bouton('SvFiles._saveFile').click();
    await site.horloge.avancer(50);
    assert.deepEqual(site.ecritures().at(-1).corps, { path: '/motd.txt', content: contenu });
});

test('enregistrement refusé : le motif s\'affiche', async () => {
    const site = await ouvrirFichiers({
        'GET /api/servers/{}/files/content': { path: '/motd.txt', filename: 'motd.txt', content: 'a' },
        'PUT /api/servers/{}/files/content': refus(403, 'Droit « gérer » requis'),
    });
    await site.lire('SvFiles')._openFile('/motd.txt');
    await site.lire('SvFiles')._saveFile('/motd.txt');
    assert.match(site.id('sv-file-msg').textContent, /Droit « gérer » requis/);
});

test('deux dossiers ouverts coup sur coup : la réponse en retard du premier est ignorée', async () => {
    const lente = differee();
    const site = await ouvrirFichiers({ 'GET /api/servers/{}/files': appel => (appel.url.includes('lent') ? lente.reponse() : { files: [{ name: 'b.txt', is_dir: false, size: 1, modified: '' }] }) });
    const F = site.lire('SvFiles');
    F._navigate('/lent'); F._navigate('/vite');
    await site.horloge.avancer(50);
    lente.rendre({ files: [{ name: 'a.txt', is_dir: false, size: 1, modified: '' }] });
    await site.horloge.avancer(50);
    const texte = site.id('sv-files-content').textContent;
    assert.ok(texte.includes('b.txt') && !texte.includes('a.txt'), texte);
});

test('dossier disparu : on le dit, au lieu de « dossier vide »', async () => {
    const site = await ouvrirFichiers({ 'GET /api/servers/{}/files': { files: [], path: '/x', error: 'Dossier introuvable' } });
    assert.match(site.id('sv-files-content').textContent, /Dossier introuvable/);
});

test('envoi de plusieurs fichiers : tous vont dans le dossier de départ, même si on en change', async () => {
    const lente = differee();
    let envois = 0;
    const site = await ouvrirFichiers({ 'POST /api/servers/{}/files/upload': () => (++envois === 1 ? lente.reponse() : {}) });
    const F = site.lire('SvFiles');
    F._currentPath = '/plugins';
    const fini = F._uploadFiles([new File(['a'], 'a.jar'), new File(['b'], 'b.jar')]);
    await site.horloge.avancer(50);
    F._navigate('/world');
    lente.rendre({});
    await site.horloge.avancer(50); await fini;
    assert.deepEqual(site.ecritures().map(e => e.options.body.get('path')), ['/plugins', '/plugins']);
});

test('envoi refusé : le motif s\'affiche', async () => {
    const site = await ouvrirFichiers({ 'POST /api/servers/{}/files/upload': refus(400, "Extension '.exe' non autorisée") });
    await site.lire('SvFiles')._uploadFiles([new File(['a'], 'a.exe')]);
    assert.match(site.id('sv-upload-progress').textContent, /Extension '\.exe' non autorisée/);
});

test('l\'accès rapide « paper-global.yml » ouvre le fichier que Paper lit', async () => {
    const site = await ouvrirFichiers();
    site.id('sv-files-quickaccess').querySelectorAll('button').find(b => b.textContent.includes('paper-global.yml')).click();
    await site.horloge.avancer(50);
    assert.equal(decodeURIComponent(site.appels.at(-1).url.split('path=')[1]), '/config/paper-global.yml');
});

test('même fichier ouvert sur deux serveurs : la réponse en retard du premier ne remplit pas l\'éditeur du second', async () => {
    const lente = differee();
    const site = await ouvrirFichiers({ 'GET /api/servers/{}/files/content': appel => (appel.url.includes('/3/') ? lente.reponse() : { filename: 'server.properties', content: 'motd=B' }) });
    const F = site.lire('SvFiles');
    F._openFile('/server.properties');
    await site.lire('App').navigateTo('server_view', 4);
    await site.horloge.avancer(50);
    site.lire('ServerView').switchTab('files');
    await site.horloge.avancer(100);
    await F._openFile('/server.properties');
    lente.rendre({ filename: 'server.properties', content: 'motd=A' });
    await site.horloge.avancer(50);
    assert.equal(site.id('sv-file-editor').value, 'motd=B');
});

test('la fin d\'un envoi ne referme pas le fichier en cours de modification', async () => {
    const lente = differee();
    const site = await ouvrirFichiers({
        'POST /api/servers/{}/files/upload': lente.reponse,
        'GET /api/servers/{}/files/content': { filename: 'motd.txt', content: 'a' },
    });
    const F = site.lire('SvFiles');
    const fini = F._uploadFiles([new File(['a'], 'a.jar')]);
    await F._openFile('/motd.txt');
    site.id('sv-file-editor').value = 'texte en cours';
    lente.rendre({});
    await site.horloge.avancer(50); await fini;
    assert.equal(site.id('sv-file-editor')?.value, 'texte en cours');
});
