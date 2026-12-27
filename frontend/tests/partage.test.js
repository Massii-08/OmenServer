'use strict';
/** Fenêtre de partage : un refus dit pourquoi, et la recherche ne montre que ce qui est demandé. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir, refus } = require('./outils/site.js');
const { differee } = require('./outils/serveur.js');

const MOTIF = 'Motif donné par le serveur';
const ACCES = { id: 7, user_id: 4, username: 'Alice', access_level: 'start', granted_by: 'essai' };

async function ouvrirPartage(api = {}, type = 'server') {
    const site = ouvrir({ api: { 'GET /api/sharing/resource/{}/{}': [ACCES], 'GET /api/sharing/users/search': [{ id: 4, username: 'Alice', role: 'player' }], ...api } });
    site.lire('SharingModal').open(3, type);
    await site.horloge.avancer(300);
    return site;
}
const dit = (site, motif) => site.toasts().some(t => t.includes(motif));
const chercher = async (site, texte) => { site.id('sharing-search-input').value = texte; site.lire('SharingModal')._onSearch(texte); await site.horloge.avancer(400); };

test('liste des accès illisible : le motif et « Réessayer », puis la liste revient', async () => {
    const site = await ouvrirPartage({ 'GET /api/sharing/resource/{}/{}': refus(403, MOTIF) });
    const liste = site.id('sharing-access-list');
    assert.ok(liste.textContent.includes(MOTIF), liste.textContent);
    site.api['GET /api/sharing/resource/{}/{}'] = [ACCES];
    site.bouton('SharingModal._loadAccessList', liste).click();
    await site.horloge.avancer(50);
    assert.ok(liste.textContent.includes('Alice'));
});

test('changer un niveau ou révoquer un accès : le refus s\'affiche', async () => {
    const site = await ouvrirPartage({ 'PUT /api/sharing/{}': refus(403, MOTIF), 'DELETE /api/sharing/{}': refus(404, 'Accès non trouvé') });
    await site.lire('SharingModal')._updateAccess(7, 'manage');
    assert.ok(dit(site, MOTIF), JSON.stringify(site.toasts()));
    site.bouton('SharingModal._revokeAccessFromEl').click();
    await site.horloge.avancer(50);
    assert.ok(dit(site, 'Accès non trouvé'), JSON.stringify(site.toasts()));
});

test('recherche d\'un compte refusée : le motif s\'affiche', async () => {
    const site = await ouvrirPartage({ 'GET /api/sharing/users/search': refus(429, MOTIF) });
    await chercher(site, 'ali');
    assert.ok(site.id('sharing-search-results').textContent.includes(MOTIF), site.id('sharing-search-results').textContent);
});

test('recherche effacée ou changée : la réponse en retard ne s\'affiche pas', async () => {
    const lente = differee();
    const site = await ouvrirPartage({ 'GET /api/sharing/users/search': appel => (appel.url.endsWith('=a') ? lente.reponse() : [{ id: 5, username: 'Bob', role: 'player' }]) });
    await chercher(site, 'a');
    await chercher(site, 'bob');
    lente.rendre([{ id: 4, username: 'Alice', role: 'player' }]);
    await site.horloge.avancer(50);
    assert.ok(site.id('sharing-search-results').textContent.includes('Bob'), site.id('sharing-search-results').textContent);
    assert.ok(!site.id('sharing-search-results').textContent.includes('Alice'));
});

test('accès accordé : la notification dit le niveau en clair, serveur ou bot', async () => {
    for (const [type, niveau, attendu] of [['server', 'manage', 'Accès complet'], ['bot', 'manage', 'Modifier le code'], ['bot', 'start', 'Utiliser']]) {
        const site = await ouvrirPartage({ 'POST /api/sharing/grant': { message: 'ok' } }, type);
        await chercher(site, 'ali');
        site.id('sharing-search-results').children[0].click();
        site.id('sharing-grant-level').value = niveau;
        site.bouton('SharingModal._grantAccess').click();
        await site.horloge.avancer(50);
        assert.ok(site.toasts().some(t => t.includes('Alice') && t.includes(attendu)), JSON.stringify(site.toasts()));
    }
});

test('accès retiré ou baissé : l\'avertissement SFTP du serveur s\'affiche, et rien sans lui', async () => {
    const AVIS = 'L\'ancien mot de passe SFTP peut encore <b>marcher</b>';
    for (const avis of [AVIS, null]) {
        const reponse = { message: 'ok', sftp_warning: avis };
        const site = await ouvrirPartage({ 'PUT /api/sharing/{}': reponse, 'DELETE /api/sharing/{}': reponse, 'POST /api/sharing/grant': reponse });
        const S = site.lire('SharingModal');
        const accorder = async () => { await chercher(site, 'ali'); site.id('sharing-search-results').children[0].click(); await S._grantAccess(); };
        for (const [nom, geste] of [['modifier', () => S._updateAccess(7, 'start')], ['révoquer', () => S._revokeAccess(7, 'Alice')], ['accorder', accorder]]) {
            const vus = () => site.document.querySelectorAll('.toast.warning').filter(t => t.textContent.includes(AVIS)).length;
            const avant = vus();
            await geste();
            assert.equal(vus() - avant, avis ? 1 : 0, nom);
            assert.ok(!site.document.querySelectorAll('.toast').some(t => /null|undefined/.test(t.textContent)), nom);
        }
    }
});
