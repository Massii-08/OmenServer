'use strict';
/** Page « Bots » : aucun code écrasé, chaque refus se voit, et un suivi ne redessine jamais une autre page. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir, refus } = require('./outils/site.js');
const { differee } = require('./outils/serveur.js');

const MOTIF = 'Motif donné par le serveur';
const bot = plus => ({ id: 7, name: 'Alpha', bot_type: 'custom', description: '', status: 'stopped', owner_id: 1, ...plus });
const TRAVAIL = { found: true, job_id: 'j1', filename: 'obligations.xlsx', mode: 'all', status: 'running' };
const SUIVI = { status: 'running', progress: '1/9', progress_percent: 11, stats: {}, logs: ['ligne'], processed: 1 };
const FIN = { ...SUIVI, status: 'completed', progress_percent: 100, result_file: 'r.xlsx', filename: 'obligations.xlsx' };

async function ouvrirBots(api = {}, options = {}) {
    const site = ouvrir({ api: {
        'GET /api/bots': [bot(), bot({ id: 8, name: 'Beta', status: 'running' })],
        'GET /api/bots/{}/code': appel => ({ code: `# code de ${appel.url.split('/')[3]}` }),
        'GET /api/bots/{}/logs': { logs: ['première ligne'], count: 1 }, 'GET /api/scheduler/bot/{}': [], ...api,
    }, ...options });
    site.lire('App').navigateTo('bots');         // sans attendre : une lecture lente ne bloque pas le test
    await site.horloge.avancer(50);
    return site;
}
const dit = (site, motif) => site.toasts().some(t => t.includes(motif));
const surReglages = site => site.contenu().textContent.includes(site.lire('Lang').t('settings.title'));

// ------------------------------------------------------------------ éditeur

test('code illisible : le motif et « Réessayer », jamais un éditeur vide prêt à écraser le bot', async () => {
    const site = await ouvrirBots({ 'GET /api/bots/{}/code': refus(500, MOTIF) });
    site.bouton('openEditor(7)').click();
    await site.horloge.avancer(50);
    assert.ok(!site.id('bot-code-editor'), 'un éditeur vide s\'ouvre');
    assert.ok(site.id('bot-detail').textContent.includes(MOTIF));
    await site.lire('BotsModule').saveCode(7);
    assert.equal(site.ecritures().length, 0, 'un code vide est envoyé');
    site.api['GET /api/bots/{}/code'] = { code: 'print(1)' };
    site.id('bot-detail').querySelector('button').click();
    await site.horloge.avancer(50);
    assert.equal(site.id('bot-code-editor').value, 'print(1)');
});

test('deux codes demandés coup sur coup : c\'est le dernier qui reste ouvert', async () => {
    const lent = differee();
    const site = await ouvrirBots({ 'GET /api/bots/{}/code': appel => (appel.url.includes('/7/') ? lent.reponse() : { code: '# code de 8' }) });
    site.bouton('openEditor(7)').click();
    site.bouton('openEditor(8)').click();
    await site.horloge.avancer(50);
    site.id('bot-code-editor').value = 'texte en cours de frappe';
    lent.rendre({ code: '# code de 7' });
    await site.horloge.avancer(50);
    assert.equal(site.id('bot-code-editor').value, 'texte en cours de frappe');
});

test('touche Tab : quatre espaces, et le curseur juste après', async () => {
    const site = await ouvrirBots({ 'GET /api/bots/{}/code': { code: 'if x:\nreturn 1' } });
    site.bouton('openEditor(7)').click();
    await site.horloge.avancer(50);
    const editeur = site.id('bot-code-editor');
    editeur.setSelectionRange(6, 6);
    await editeur.dispatchEvent(Object.assign(new site.fenetre.Event('keydown'), { key: 'Tab' }));
    assert.equal(editeur.value, 'if x:\n    return 1');
    assert.deepEqual([editeur.selectionStart, editeur.selectionEnd], [10, 10]);
});

test('enregistrement refusé : le motif du serveur', async () => {
    const site = await ouvrirBots({ 'PUT /api/bots/{}/code': refus(403, MOTIF) });
    site.bouton('openEditor(7)').click();
    await site.horloge.avancer(50);
    site.bouton('saveCode(7)').click();
    await site.horloge.avancer(50);
    assert.ok(site.id('code-save-msg').textContent.includes(MOTIF));
});

// ------------------------------------------------------------------ liste et refus

test('liste illisible : le motif et « Réessayer », puis la dernière liste connue reste', async () => {
    const site = await ouvrirBots({ 'GET /api/bots': refus(500, MOTIF) });
    assert.ok(site.id('bots-grid').textContent.includes(MOTIF));
    site.api['GET /api/bots'] = [bot()];
    site.id('bots-grid').querySelector('button').click();
    await site.horloge.avancer(50);
    assert.match(site.id('bots-grid').textContent, /Alpha/);
    site.api['GET /api/bots'] = refus(502, 'panne passagère');
    await site.horloge.avancer(5000);
    assert.match(site.id('bots-grid').textContent, /Alpha/);
});

test('journal ou tâches illisibles : le motif, et non « aucun »', async () => {
    const site = await ouvrirBots({ 'GET /api/bots/{}/logs': refus(500, MOTIF), 'GET /api/scheduler/bot/{}': refus(500, MOTIF) });
    for (const geste of ['showBotDetail(7)', 'showScheduler(7)']) {
        const [methode] = geste.split('(');
        await site.lire('BotsModule')[methode](7);
        assert.ok(site.id('bot-detail').textContent.includes(MOTIF), geste);
        assert.ok(site.bouton(geste, site.id('bot-detail')), `${geste} : pas de « Réessayer »`);
    }
});

for (const [geste, appui, adresse] of [
    ['Arrêter', 'stopBot(8)', 'POST /api/bots/{}/stop'], ['Démarrer', 'startBot(7)', 'POST /api/bots/{}/start'], ['Supprimer', 'deleteBot(7)', 'DELETE /api/bots/{}'],
]) {
    test(`${geste} refusé : le motif s'affiche`, async () => {
        const site = await ouvrirBots({ [adresse]: refus(500, MOTIF) });
        site.bouton(appui).click();
        await site.horloge.avancer(50);
        assert.ok(dit(site, MOTIF));
    });
}

test('création refusée (quota) : le motif du serveur', async () => {
    const site = await ouvrirBots({ 'POST /api/bots': refus(403, MOTIF) });
    site.bouton('showCreateForm()').click();
    site.id('bot-name').value = 'Quatrième';
    site.bouton('createBot()').click();
    await site.horloge.avancer(50);
    assert.ok(site.id('bot-create-msg').textContent.includes(MOTIF));
});

test('tâche planifiée : pause ou suppression refusée, le motif s\'affiche', async () => {
    const site = await ouvrirBots({
        'GET /api/scheduler/bot/{}': [{ id: 4, task_type: 'bot_start', interval_hours: 6, enabled: true }],
        'POST /api/scheduler/{}/toggle': refus(403, MOTIF), 'DELETE /api/scheduler/{}': refus(403, `${MOTIF} bis`),
    });
    site.bouton('showScheduler(7)').click();
    await site.horloge.avancer(50);
    site.bouton('toggleBotTask').click();
    await site.horloge.avancer(50);
    assert.ok(dit(site, MOTIF));
    site.bouton('deleteBotTask').click();
    await site.horloge.avancer(50);
    assert.ok(dit(site, `${MOTIF} bis`));
});

// ------------------------------------------------------------------ page quittée

test('page quittée pendant son chargement : la liste n\'est plus relue', async () => {
    const lente = differee();
    const site = await ouvrirBots({ 'GET /api/bots': () => lente.reponse() });
    await site.lire('App').navigateTo('settings');
    lente.rendre([bot()]);
    await site.horloge.avancer(50);
    const avant = site.appels.filter(a => a.url === '/api/bots').length;
    await site.horloge.avancer(20000);
    assert.equal(site.appels.filter(a => a.url === '/api/bots').length, avant);
});

for (const [nom, ouvreur, base] of [['Yield', 'openYieldBot', '/api/bots/yield'], ['Bond Scanner', 'openBondScanner', '/api/bots/scanner']]) {
    const suivis = site => site.appels.filter(a => a.url.startsWith(`${base}/status`)).length;

    test(`${nom} : page quittée, le suivi s'arrête et la fin du travail ne remplace pas l'autre page`, async () => {
        const site = await ouvrirBots({ [`GET ${base}/active`]: TRAVAIL, [`GET ${base}/status/{}`]: SUIVI });
        await site.lire('BotsModule')[ouvreur]();
        await site.horloge.avancer(2100);
        assert.ok(suivis(site) >= 2);
        site.api[`GET ${base}/status/{}`] = FIN;
        await site.horloge.avancer(2000);                    // la fin est lue ; le bilan s'affiche une seconde après
        await site.lire('App').navigateTo('settings');
        const avant = suivis(site);
        await site.horloge.avancer(9000);
        assert.ok(surReglages(site), 'le bilan a remplacé la page ouverte');
        assert.equal(suivis(site), avant, 'le suivi continue après le départ');
    });

    test(`${nom} : page quittée en plein travail, plus aucune demande`, async () => {
        const site = await ouvrirBots({ [`GET ${base}/active`]: TRAVAIL, [`GET ${base}/status/{}`]: SUIVI });
        await site.lire('BotsModule')[ouvreur]();
        await site.horloge.avancer(2100);
        await site.lire('App').navigateTo('settings');
        const avant = suivis(site);
        await site.horloge.avancer(9000);
        assert.equal(suivis(site), avant);
    });

    test(`${nom} : page quittée pendant l'ouverture, l'autre page reste`, async () => {
        const lente = differee();
        const site = await ouvrirBots({ [`GET ${base}/active`]: () => lente.reponse() });
        site.lire('BotsModule')[ouvreur]();
        await site.horloge.avancer(50);
        await site.lire('App').navigateTo('settings');
        lente.rendre({ found: false });
        await site.horloge.avancer(100);
        assert.ok(surReglages(site));
    });

    test(`${nom} : arrêt refusé, le motif s'affiche`, async () => {
        const site = await ouvrirBots({ [`GET ${base}/active`]: TRAVAIL, [`GET ${base}/status/{}`]: SUIVI, [`POST ${base}/stop/{}`]: refus(500, MOTIF) });
        await site.lire('BotsModule')[ouvreur]();
        await site.horloge.avancer(50);
        site.bouton(nom === 'Yield' ? '_stopYieldBot' : '_stopScanner').click();
        await site.horloge.avancer(50);
        assert.ok(dit(site, MOTIF));
    });
}
