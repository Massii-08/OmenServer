'use strict';
/** Session et appels à l'API : ce que voit l'utilisateur quand le serveur refuse, redémarre ou ne répond pas. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir, refus } = require('./outils/site.js');

test('saisie refusée par le serveur (422) : une phrase, jamais « [object Object] »', async () => {
    const site = ouvrir({ defaut: [], api: {
        'POST /api/auth/admin/create-user': { statut: 422, corps: { detail: [{ loc: ['body', 'password'], msg: 'Field required', type: 'missing' }] } },
    } });
    await site.lire('App').navigateTo('users');
    site.id('new-user-name').value = 'lea'; site.id('new-user-pass').value = 'motdepasse';
    await site.lire('App').createUser();
    assert.match(site.id('create-user-msg').textContent, /password : Field required/);
});

test('session expirée : un message, puis la page de connexion', async () => {
    const site = ouvrir({ api: { 'GET /api/x': refus(401) } });
    assert.equal(await site.lire('Auth').apiCall('/api/x'), null);
    assert.equal(site.lire('Auth').isLoggedIn(), false);
    assert.deepEqual(site.navigations, ['/login']);
    assert.equal(site.toasts().length, 1);
});

test('serveur injoignable : une seule bannière, retirée au retour du serveur', async () => {
    const site = ouvrir({ api: { 'GET /api/x': new TypeError('Failed to fetch'), 'GET /api/health': new TypeError('Failed to fetch') } });
    const Auth = site.lire('Auth');
    await Auth.apiCall('/api/x'); await Auth.apiCall('/api/x');
    const bannieres = () => site.document.body.children.filter(e => e.id === 'network-error-banner').length;
    assert.equal(bannieres(), 1);
    await site.horloge.avancer(7000);
    assert.equal(bannieres(), 1);
    site.api['GET /api/health'] = { status: 'ok' };
    await site.horloge.avancer(6000);
    assert.equal(bannieres(), 0);
    assert.equal(site.horloge.periodiques(), 0);
});

// --- Inscription par invitation ---

async function inscrire(api) {
    const site = ouvrir({ page: 'login.html', compte: null, api: { 'GET /api/auth/setup-needed': { setup_needed: false }, ...api } });
    await site.lire('LoginPage').init();
    site.id('join-code').value = 'abc12345'; site.id('join-username').value = 'lea'; site.id('join-password').value = 'motdepasse';
    await site.lire('LoginPage').joinWithInvite();
    return site;
}

test('après une inscription par invitation, la personne est connectée', async () => {
    const lea = { id: 2, username: 'lea', is_admin: false, role: 'player' };
    const site = await inscrire({ 'POST /api/auth/join/{}': { access_token: 'jeton-lea', token_type: 'bearer', user: lea } });
    assert.deepEqual(site.navigations, ['/']);
    assert.equal(site.lire('Auth').getToken(), 'jeton-lea');
    assert.deepEqual(JSON.parse(JSON.stringify(site.lire('Auth').getUser())), lea);
});

test('inscription refusée : le motif s\'affiche', async () => {
    const site = await inscrire({ 'POST /api/auth/join/{}': refus(400, 'Cette invitation est épuisée') });
    assert.deepEqual(site.navigations, []);
    assert.equal(site.id('login-error').textContent, 'Cette invitation est épuisée');
});
