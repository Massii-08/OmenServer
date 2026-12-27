'use strict';
/** Page Utilisateurs et invitations : chaque clic fait ce qu'il dit, chaque refus se voit. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir, refus } = require('./outils/site.js');

const LEA = { id: 2, username: 'lea', role: 'player', is_admin: false, allowed_modules: null, created_at: null };
const INVITATION = { id: 7, code: 'abc12345', role: 'player', role_name: 'Joueur', uses: 0, never_expires: false, expires_at: '01/01/2027 10:00' };

async function pageComptes(lea = {}, api = {}) {
    const site = ouvrir({ api: {
        'GET /api/auth/admin/users': [{ id: 1, username: 'essai', role: 'admin', is_admin: true, allowed_modules: null, created_at: null }, { ...LEA, ...lea }],
        'GET /api/auth/invitations': { invitations: [INVITATION] },
        ...api,
    } });
    await site.lire('App').navigateTo('users');
    await site.horloge.avancer(200);
    const badge = m => site.document.querySelector(`#user-modules-2 [data-module="${m}"]`);
    const cliquer = async m => { badge(m).click(); await site.horloge.avancer(50); return site.ecritures().at(-1).corps.allowed_modules; };
    const roles = () => site.contenu().querySelectorAll('select').find(s => (s.getAttribute('onchange') || '').includes('_changeRoleAdmin(2'));
    return { site, badge, cliquer, roles };
}
const tri = l => l && [...l].sort();

// --- Modules autorisés ---

test('retirer un module à un compte qui les a tous ne retire que celui-là', async () => {
    const { cliquer } = await pageComptes({ allowed_modules: null });
    assert.deepEqual(tri(await cliquer('web')), ['bots', 'game_server', 'network']);
});

test('donner un module à un compte limité ajoute celui-là, et rien d\'autre', async () => {
    const { cliquer } = await pageComptes({ allowed_modules: ['bots'] });
    assert.deepEqual(tri(await cliquer('web')), ['bots', 'web']);
});

test('deux clics sur un module reviennent au point de départ', async () => {
    const { cliquer } = await pageComptes({ allowed_modules: ['bots'] });
    await cliquer('web');
    assert.deepEqual(tri(await cliquer('web')), ['bots']);
});

test('redonner le dernier module manquant remet « tous » (null)', async () => {
    const { cliquer } = await pageComptes({ allowed_modules: ['bots', 'web', 'network'] });
    assert.equal(await cliquer('game_server'), null);
});

// --- Rôles ---

test('changer un rôle appelle la route qui accepte les huit rôles du menu', async () => {
    const { site, roles } = await pageComptes();
    const menu = roles();
    menu.value = 'trader'; menu.emettre('change');
    await site.horloge.avancer(50);
    const appel = site.ecritures().at(-1);
    assert.deepEqual([appel.methode, appel.url, appel.corps], ['PUT', '/api/auth/users/2/role', { role: 'trader' }]);
});

test('rôle refusé : le motif s\'affiche et le menu reprend le vrai rôle', async () => {
    const { site, roles } = await pageComptes({}, { 'PUT /api/auth/users/{}/role': refus(400, 'Rôle invalide: x') });
    roles().value = 'trader'; roles().emettre('change');
    await site.horloge.avancer(50);
    assert.ok(site.toasts().some(t => t.includes('Rôle invalide: x')), site.toasts().join('|'));
    assert.equal(roles().value, 'player');
});

test('compte créé avec un rôle : si le rôle est refusé, on le dit', async () => {
    const { site } = await pageComptes({}, {
        'POST /api/auth/admin/create-user': { id: 9, username: 'max', is_admin: false },
        'PUT /api/auth/users/{}/role': refus(400, 'Rôle invalide: x'),
    });
    site.id('new-user-name').value = 'max'; site.id('new-user-pass').value = 'motdepasse'; site.id('new-user-role').value = 'trader';
    await site.lire('App').createUser();
    await site.horloge.avancer(50);
    assert.ok(site.id('create-user-msg').textContent.includes('Rôle invalide: x'), site.id('create-user-msg').textContent);
});

// --- Refus visibles ---

for (const [nom, route, agir] of [
    ['supprimer un compte', 'DELETE /api/auth/admin/users/{}', App => App._deleteUserAdmin(2)],
    ['supprimer une invitation', 'DELETE /api/auth/invitations/{}', App => App.deleteInvitation(7)],
]) test(`${nom} : un refus se voit`, async () => {
    const { site } = await pageComptes({}, { [route]: refus(400, 'motif du refus') });
    await agir(site.lire('App'));
    assert.ok(site.toasts().some(t => t.includes('motif du refus')), 'aucune notification');
});

test('créer une invitation : un refus se voit', async () => {
    const { site } = await pageComptes({}, { 'POST /api/auth/invitations': refus(403, 'motif du refus') });
    await site.lire('App').createInvitation();
    assert.ok(site.id('invite-result').textContent.includes('motif du refus'));
});

test('invitations ou comptes illisibles : le motif et « Réessayer », pas « aucune invitation »', async () => {
    const { site } = await pageComptes({}, { 'GET /api/auth/invitations': refus(500, 'liste fermée'), 'GET /api/auth/admin/users': refus(500, 'comptes fermés') });
    for (const [zone, motif] of [['invitations-list', 'liste fermée'], ['users-admin-list', 'comptes fermés']]) {
        assert.ok(site.id(zone).textContent.includes(motif), site.id(zone).textContent);
        assert.ok(site.id(zone).querySelector('button'), 'bouton « Réessayer »');
    }
});

// --- Mot de passe ---

test('nouveau mot de passe : le minimum annoncé est celui du serveur (8)', async () => {
    const site = ouvrir();
    await site.lire('App').navigateTo('settings');
    site.id('current-password').value = 'ancien-mot'; site.id('new-password').value = 'court12'; site.id('confirm-password').value = 'court12';
    await site.lire('App').changePassword();
    assert.deepEqual(site.ecritures(), []);
    assert.match(site.id('password-message').textContent, /8/);
});

test('compte créé par l\'admin : le minimum annoncé est celui du serveur (8)', async () => {
    const { site } = await pageComptes({}, {});
    const avant = site.ecritures().length;
    site.id('new-user-name').value = 'max'; site.id('new-user-pass').value = 'court12';
    await site.lire('App').createUser();
    assert.equal(site.ecritures().length, avant);
    assert.match(site.id('create-user-msg').textContent, /8/);
});

test('la ligne d\'un compte montre qu\'elle se déplie, et passe à la ligne sur un téléphone', async () => {
    const { site } = await pageComptes({}, {});
    const fleche = site.document.querySelector('[id^="user-chevron-"]');
    assert.equal(fleche.textContent, '▾');
    assert.match(fleche.parentElement.parentElement.getAttribute('style'), /flex-wrap:\s*wrap/);
});

test('rôle changé ou compte supprimé : l\'avertissement SFTP du serveur s\'affiche', async () => {
    const reponse = { message: 'ok', sftp_warning: 'Avis SFTP' };
    for (const geste of [A => A._changeRoleAdmin(2, 'player'), A => A._deleteUserAdmin(2)]) {
        const { site } = await pageComptes({}, { 'PUT /api/auth/users/{}/role': reponse, 'DELETE /api/auth/admin/users/{}': reponse });
        await geste(site.lire('App'));
        assert.equal(site.document.querySelectorAll('.toast.warning').filter(t => t.textContent.includes('Avis SFTP')).length, 1);
    }
});
