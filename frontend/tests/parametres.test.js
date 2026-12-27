'use strict';
/** Paramètres : rien n'est enregistré sans avoir été lu, et chaque refus se voit. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir, refus } = require('./outils/site.js');

const MOTIF = 'Motif donné par le serveur';
const ARRET = { enabled: true, shutdown_hour: '02:30', wake_hour: '06:15', last_shutdown: '2026-12-26T01:05:00', rtcwake_available: true };
const API = { 'GET /api/power/schedule': ARRET, 'GET /api/nodes/key': { key: 'cle-d-essai' } };
const dit = (site, motif) => site.toasts().some(t => t.includes(motif));

async function ouvrirParametres(api = {}, options = {}) {
    const site = ouvrir({ api: { ...API, ...api }, ...options });
    await site.lire('App').navigateTo('settings');
    await site.horloge.avancer(200);
    return site;
}

test('extinction programmée illisible : le motif, et « Enregistrer » n\'écrase pas les vrais horaires', async () => {
    const site = await ouvrirParametres({ 'GET /api/power/schedule': refus(500, MOTIF) });
    assert.ok(site.id('power-msg').textContent.includes(MOTIF), site.id('power-msg').textContent);
    site.bouton('_savePowerSchedule').click();
    await site.horloge.avancer(100);
    assert.deepEqual(site.ecritures(), []);
    site.api['GET /api/power/schedule'] = ARRET;
    await site.lire('App')._loadPowerSchedule();
    site.bouton('_savePowerSchedule').click();
    await site.horloge.avancer(100);
    assert.deepEqual(site.ecritures().map(e => e.corps), [{ enabled: true, shutdown_hour: '02:30', wake_hour: '06:15' }]);
});

test('dernière extinction : une heure lisible dans les trois langues', async () => {
    for (const [langue, heure] of [['fr', '01:05'], ['en', '01:05 AM'], ['it', '01:05']]) {
        const site = await ouvrirParametres({}, { langue });
        assert.ok(site.id('power-last-info').textContent.includes(heure), `${langue} : ${site.id('power-last-info').textContent}`);
    }
});

test('clé des PC : illisible = le motif ; renouvelée = masquée ; refusée = le motif', async () => {
    let site = await ouvrirParametres({ 'GET /api/nodes/key': refus(500, MOTIF) });
    assert.ok(site.id('nodes-api-key').textContent.includes(MOTIF), site.id('nodes-api-key').textContent);

    site = await ouvrirParametres({ 'POST /api/nodes/key/reset': { key: 'nouvelle-cle', message: 'Mettez à jour les PC' } });
    site.bouton('_toggleNodesKeyVisibility').click();
    assert.equal(site.id('nodes-api-key').textContent, 'cle-d-essai');
    site.bouton('_resetNodesKey').click();
    await site.horloge.avancer(100);
    assert.match(site.id('nodes-api-key').textContent, /^•+$/);
    assert.equal(site.id('nodes-key-toggle').textContent, site.lire('Lang').t('nodes.show'));
    site.bouton('_toggleNodesKeyVisibility').click();
    assert.equal(site.id('nodes-api-key').textContent, 'nouvelle-cle');

    site.api['POST /api/nodes/key/reset'] = refus(403, MOTIF);
    site.bouton('_resetNodesKey').click();
    await site.horloge.avancer(100);
    assert.ok(dit(site, MOTIF));
});

test('mot de passe : serveur injoignable ou en panne, l\'attente se termine par un message', async () => {
    for (const panne of [new Error('réseau'), { statut: 502, corps: '<html>Bad gateway</html>' }, refus(400, MOTIF)]) {
        const site = await ouvrirParametres({ 'PUT /api/auth/change-password': panne });
        for (const id of ['current-password', 'new-password', 'confirm-password']) site.id(id).value = 'motdepasse-essai';
        site.lire('App').changePassword();
        await site.horloge.avancer(500);
        const texte = site.id('password-message').textContent;
        assert.ok(texte && texte !== site.lire('Lang').t('settings.pwd_changing'), texte);
    }
});

test('extinction programmée : rien à saisir tant qu\'elle n\'est pas lue, « Réessayer » rend la main', async () => {
    const site = await ouvrirParametres({ 'GET /api/power/schedule': refus(502, MOTIF) });
    const champs = () => [...['power-enabled', 'power-shutdown-hour', 'power-wake-hour'].map(id => site.id(id)), site.bouton('_savePowerSchedule')];
    assert.deepEqual(champs().map(c => c.disabled), [true, true, true, true]);
    site.api['GET /api/power/schedule'] = ARRET;
    site.id('power-msg').querySelector('button').click();
    await site.horloge.avancer(100);
    assert.deepEqual(champs().map(c => c.disabled), [false, false, false, false]);
    assert.equal(site.id('power-shutdown-hour').value, '02:30');
    assert.equal(site.id('power-msg').textContent, '');
});

test('extinction programmée : deux enregistrements coup sur coup partent tous les deux, et la saisie reste', async () => {
    const site = await ouvrirParametres({ 'PUT /api/power/schedule': appel => ({ message: 'ok', config: { ...ARRET, ...appel.corps } }) });
    // Une relecture après l'enregistrement remettrait l'ancienne heure sur celle qu'on retape
    site.api['GET /api/power/schedule'] = ARRET;
    for (const heure of ['23:00', '23:30']) {
        site.id('power-shutdown-hour').value = heure;
        site.bouton('_savePowerSchedule').click();
        await site.horloge.avancer(600);
    }
    assert.deepEqual(site.ecritures().map(e => e.corps.shutdown_hour), ['23:00', '23:30']);
    assert.equal(site.id('power-shutdown-hour').value, '23:30');
    assert.match(site.id('power-last-info').textContent, /23:30/);
});
