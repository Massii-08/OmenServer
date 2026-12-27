'use strict';
/** Market Pulse : la fenêtre d'une bourse répond aux clics, l'état affiché est le vrai, un cours ancien porte son heure. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir, refus } = require('./outils/site.js');
const { differee } = require('./outils/serveur.js');

const MOTIF = 'Motif donné par le serveur';
const RELEVE = 1798344000;                                   // heure du rapport (secondes)
const iso = decalage => new Date((RELEVE + decalage) * 1000).toISOString().replace('Z', '+00:00');
const heure = (site, decalage) => site.lire('MarketModule')._dateTime(RELEVE + decalage);
const marche = plus => ({ symbol: 'FTSEMIB.MI', label: 'FTSE MIB (Milano)', region: 'europe', kind: 'index', price: 51698.19, prev_close: 51000, change_pct: 1.37, clock: { status: 'closed' }, gap: null, ...plus });
const bourse = (index, plus) => ({ exchange: 'milano', label: 'Borsa Italiana', session: {}, index, news: {}, agenda: [], followed: [], selected: true, generated_at: RELEVE,
    discovered: [{ symbol: 'RACE.MI', name: 'Ferrari', mentions: 3 }], ...plus });

async function ouvrirMarche(api = {}, m = marche()) {
    const site = ouvrir({ api: {
        'GET /api/bots': [], 'GET /api/bots/market/active': { found: true, job_id: 'a1', status: 'completed' },
        'GET /api/bots/market/snapshot': { job_id: 'a1', snapshot: { generated_at: RELEVE, markets: [m], errors: [] }, history: null, news: null, report: 'Rapport' },
        'GET /api/bots/market/briefings': { job_id: 'a1', briefings: { milano: bourse(m) } },
        'GET /api/bots/market/prefs': { prefs: { borse: ['milano'], titoli: {}, opzioni: {} }, groups: [], exchanges: [] },
        'GET /api/bots/market/schedule': { enabled: false, time: '07:30', days: 'weekdays' }, ...api,
    } });
    await site.lire('App').navigateTo('bots');
    site.lire('BotsModule').openMarket();                     // sans attendre : une lecture lente ne bloque pas le test
    await site.horloge.avancer(100);
    return site;
}
const dit = (site, motif) => site.toasts().some(t => t.includes(motif));
const fenetre = site => site.id('mkt-overlay').textContent;
const ouvrirBourse = site => site.document.querySelector('[data-mkt-open]').click();

// ------------------------------------------------------------------ fenêtre d'une bourse

test('fenêtre d\'une bourse : « Fermer », le fond et Échap ferment ; un clic dedans, non', async () => {
    const site = await ouvrirMarche();
    ouvrirBourse(site);
    assert.match(fenetre(site), /Ferrari/);
    site.id('mkt-overlay').querySelector('h3').click();
    assert.match(fenetre(site), /Ferrari/, 'un clic dans la fenêtre la ferme');
    site.id('mkt-overlay').querySelector('button[data-mkt-close]').click();
    assert.equal(fenetre(site), '', '« Fermer » ne ferme pas');
    ouvrirBourse(site);
    site.id('mkt-overlay').children[0].click();
    assert.equal(fenetre(site), '', 'le fond ne ferme pas');
    ouvrirBourse(site);
    await site.document.dispatchEvent(Object.assign(new site.fenetre.Event('keydown'), { key: 'Escape' }));
    assert.equal(fenetre(site), '');
});

test('« Suivre » enregistre le titre, une seule fois même après plusieurs visites', async () => {
    const site = await ouvrirMarche({ 'POST /api/bots/market/prefs': {} });
    for (let i = 0; i < 2; i++) { site.lire('MarketModule').back(); await site.horloge.avancer(50); site.lire('BotsModule').openMarket(); await site.horloge.avancer(100); }
    ouvrirBourse(site);
    site.id('mkt-overlay').querySelector('[data-mkt-follow]').click();
    await site.horloge.avancer(50);
    const envois = site.ecritures().filter(a => a.url === '/api/bots/market/prefs');
    assert.equal(envois.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(envois[0].corps)).titoli, { milano: ['RACE.MI'] });
});

test('« Suivre » refusé : le motif du serveur', async () => {
    const site = await ouvrirMarche({ 'POST /api/bots/market/prefs': refus(503, MOTIF) });
    ouvrirBourse(site);
    site.id('mkt-overlay').querySelector('[data-mkt-follow]').click();
    await site.horloge.avancer(50);
    assert.ok(dit(site, MOTIF));
});

// ------------------------------------------------------------------ relevé

test('arrêt refusé : le relevé reste « en cours », suivi, et le motif s\'affiche', async () => {
    const site = await ouvrirMarche({ 'GET /api/bots/market/active': { found: true, job_id: 'a1', status: 'running' }, 'GET /api/bots/market/status/{}': { status: 'running' }, 'POST /api/bots/market/stop/{}': refus(500, MOTIF) });
    site.id('mkt-stop-btn').click();
    await site.horloge.avancer(50);
    assert.ok(dit(site, MOTIF));
    assert.ok(site.id('mkt-status').textContent.trim(), 'affiché comme arrêté');
    const avant = site.appels.length;
    await site.horloge.avancer(3500);
    assert.ok(site.appels.slice(avant).some(a => a.url.includes('/status/')), 'le suivi s\'est arrêté');
});

test('relevé en échec : c\'est dit, et non passé sous silence', async () => {
    const site = await ouvrirMarche({ 'GET /api/bots/market/active': { found: true, job_id: 'a1', status: 'running' }, 'GET /api/bots/market/status/{}': { status: 'error' } });
    await site.horloge.avancer(3500);
    assert.ok(dit(site, site.lire('Lang').t('market.run_failed')));
});

test('statistiques historiques : affichées quand le moteur en a calculé', async () => {
    const site = await ouvrirMarche({ 'GET /api/bots/market/snapshot': { job_id: 'a1', snapshot: { generated_at: RELEVE, markets: [marche()], errors: [] }, news: null, report: '',
        history: { stats: { 'FTSEMIB.MI': { label: 'FTSE MIB', n_sessions: 254, weekday_stats: { 'lunedì': { n: 50, avg_gap_pct: 0.12, pct_up: 54 } }, biggest_gaps: [] } }, errors: [] } } });
    assert.match(site.id('mkt-body').textContent, /lunedì/);
});

test('relevé ou bourses illisibles : le motif et « Réessayer » ; ensuite la dernière page reste', async () => {
    const panne = refus(500, MOTIF);
    const site = await ouvrirMarche({ 'GET /api/bots/market/snapshot': panne, 'GET /api/bots/market/briefings': panne });
    for (const zone of ['mkt-body', 'mkt-briefings']) {
        assert.ok(site.id(zone).textContent.includes(MOTIF), zone);
        assert.ok(site.id(zone).querySelector('button'), `${zone} : pas de « Réessayer »`);
    }
    const bon = await ouvrirMarche();
    bon.api['GET /api/bots/market/snapshot'] = refus(502, 'panne passagère');
    await bon.horloge.avancer(61000);
    assert.match(bon.id('mkt-body').textContent, /FTSE MIB/);
});

// ------------------------------------------------------------------ heure du cours

test('cours plus ancien que le rapport : son heure est écrite, sur la tuile et dans l\'horloge', async () => {
    const site = await ouvrirMarche({}, marche({ as_of: iso(-7200) }));
    for (const zone of ['mkt-briefings', 'mkt-body']) assert.ok(site.id(zone).textContent.includes(heure(site, -7200)), zone);
    ouvrirBourse(site);
    assert.ok(fenetre(site).includes(heure(site, -7200)));
});

test('même heure que le rapport, heure absente ou illisible : rien de plus', async () => {
    const temoin = await ouvrirMarche();
    for (const as_of of [iso(0), iso(-20), null, '', 'pas une date']) {
        const site = await ouvrirMarche({}, marche({ as_of }));
        for (const zone of ['mkt-briefings', 'mkt-body']) assert.equal(site.id(zone).textContent, temoin.id(zone).textContent, `${zone} avec ${as_of}`);
    }
});

test('nouveau relevé pendant la lecture : la tuile restée ancienne prend son heure', async () => {
    const site = await ouvrirMarche({}, marche({ as_of: iso(0) }));
    site.api['GET /api/bots/market/snapshot'] = { job_id: 'a2', snapshot: { generated_at: RELEVE + 3600, markets: [marche({ as_of: iso(3600) })], errors: [] } };
    await site.horloge.avancer(61000);
    assert.ok(site.id('mkt-briefings').textContent.includes(heure(site, 0)));
});

// ------------------------------------------------------------------ page quittée

test('page quittée pendant son chargement : plus aucune demande ensuite', async () => {
    for (const adresse of ['active', 'snapshot']) {
        const lente = differee();
        const site = await ouvrirMarche({ [`GET /api/bots/market/${adresse}`]: () => lente.reponse() });
        await site.lire('App').navigateTo('settings');
        lente.rendre({ found: true, job_id: 'a1', status: 'running', snapshot: null });
        await site.horloge.avancer(100);
        const avant = site.appels.filter(a => a.url.includes('/market/')).length;
        await site.horloge.avancer(130000);
        assert.equal(site.appels.filter(a => a.url.includes('/market/')).length, avant, adresse);
    }
});
