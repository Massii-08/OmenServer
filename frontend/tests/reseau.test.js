'use strict';
/** Réseau et surveillance : aucun chargement sans fin, chaque refus se voit, les heures et les durées sont justes. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir, refus } = require('./outils/site.js');
const { differee } = require('./outils/serveur.js');

const MOTIF = 'Motif donné par le serveur';
const STATS = {
    cpu: { percent: 10, count: 4 }, memory: { percent: 20, used_gb: 3, total_gb: 15 }, disk: { percent: 30, used_gb: 300, total_gb: 1000 },
    temperature: { available: false, cpu_temp: null }, network: { bytes_sent_mb: 12, bytes_recv_mb: 34 },
};
const API = {
    'GET /api/network/status': { online: true, latency_ms: 12, quality: 'excellent', quality_label: 'Excellent', public_ip: '1.2.3.4', local_ip: '192.168.1.2' },
    'GET /api/network/history': { logs: [] }, 'GET /api/network/devices': [{ id: 4, name: 'Salon', mac_address: 'AA:BB:CC:DD:EE:FF', ip_hint: null, last_wake: null }],
    'GET /api/monitoring/system': { hostname: 'omen', os: 'Linux', uptime_hours: 36 }, 'GET /api/monitoring/stats': STATS, 'GET /api/nodes': [],
};

async function ouvrirReseau(api = {}, attente = 200) {
    const site = ouvrir({ api: { ...API, ...api } });
    site.lire('App').navigateTo('network');                  // sans attendre : une lecture lente ne bloque pas le test
    await site.horloge.avancer(attente);
    return site;
}
const dit = (site, motif) => site.toasts().some(t => t.includes(motif));

test('supprimer un appareil : le bouton a un nom, et un refus s\'affiche', async () => {
    const site = await ouvrirReseau({ 'DELETE /api/network/devices/{}': refus(403, MOTIF) });
    const bouton = site.bouton('NetworkModule.deleteDevice');
    assert.equal(bouton.textContent.trim(), site.lire('Lang').t('common.delete'));
    bouton.click();
    await site.horloge.avancer(100);
    assert.ok(dit(site, MOTIF));
});

for (const [zone, route] of [['net-status-cards', 'GET /api/network/status'], ['net-history', 'GET /api/network/history'], ['net-wol', 'GET /api/network/devices']]) {
    test(`${zone} illisible : le motif s'affiche et « Réessayer » relit`, async () => {
        const site = await ouvrirReseau({ [route]: refus(500, MOTIF) });
        const el = site.id(zone);
        assert.ok(el.textContent.includes(MOTIF), el.textContent);
        site.api[route] = API[route];
        el.querySelector('button').click();
        await site.horloge.avancer(100);
        assert.ok(!site.id(zone).textContent.includes(MOTIF));
    });
}

for (const [action, route] of [['runPing', 'POST /api/network/ping'], ['runSpeedTest', 'POST /api/network/speedtest']]) {
    test(`${action} refusé : le motif s'affiche et le bouton revient`, async () => {
        const site = await ouvrirReseau({ [route]: refus(500, MOTIF) });
        site.bouton(`NetworkModule.${action}`).click();
        await site.horloge.avancer(100);
        assert.ok(dit(site, MOTIF));
        assert.equal(site.bouton(`NetworkModule.${action}`).disabled, false);
    });
}

test('test de débit en cours : la relecture automatique ne rend pas le bouton', async () => {
    const lent = differee();
    const site = await ouvrirReseau({ 'POST /api/network/speedtest': () => lent.reponse() });
    site.bouton('NetworkModule.runSpeedTest').click();
    await site.horloge.avancer(25000);
    assert.equal(site.bouton('NetworkModule.runSpeedTest').disabled, true);
    lent.rendre({ latency_ms: 12, download_mbps: 90, upload_mbps: null });
    await site.horloge.avancer(3000);                        // le temps que le nombre finisse de défiler
    assert.equal(site.bouton('NetworkModule.runSpeedTest').disabled, false);
    assert.ok(site.id('net-speedtest').textContent.includes('90'));
});

test('état du réseau lent : les PC et les appareils s\'affichent sans l\'attendre', async () => {
    const lent = differee();
    const site = await ouvrirReseau({ 'GET /api/network/status': () => lent.reponse() });
    assert.ok(site.id('nodes-grid').textContent.includes('omen'), site.id('nodes-grid').textContent);
    assert.ok(site.id('net-wol').textContent.includes('Salon'));
    lent.rendre(API['GET /api/network/status']);
});

test('page quittée pendant son chargement : plus aucune demande', async () => {
    const lent = differee();
    const site = await ouvrirReseau({ 'GET /api/network/status': () => lent.reponse() });
    await site.lire('App').navigateTo('settings');
    lent.rendre(API['GET /api/network/status']);
    await site.horloge.avancer(100);
    const avant = site.appels.length;
    await site.horloge.avancer(25000);
    assert.ok(!site.appels.slice(avant).some(a => a.url.includes('/network/')));
});

test('les mesures et les réveils sont en UTC : l\'heure affichée est l\'heure locale', async () => {
    const attendu = new Date('2026-12-01T10:00:00Z');
    const site = await ouvrirReseau({
        'GET /api/network/history': { logs: [{ latency_ms: 3, timestamp: '2026-12-01T10:00:00' }] },
        'GET /api/network/devices': [{ id: 4, name: 'Salon', mac_address: 'AA:BB', ip_hint: null, last_wake: '2026-12-01T10:00:00' }],
    });
    assert.ok(site.id('net-history').innerHTML.includes(attendu.toLocaleTimeString('fr-FR')), site.id('net-history').innerHTML.slice(-400));
    assert.ok(site.id('net-wol').textContent.includes(attendu.toLocaleString('fr-FR')), site.id('net-wol').textContent);
});

test('trafic réseau : la page Réseau affiche la mesure', async () => {
    const site = await ouvrirReseau();
    site.lire('Monitoring').start();                         // lancé une fois au démarrage du site, sur toutes les pages
    await site.horloge.avancer(100);
    assert.match(site.id('stat-network').textContent, /12.*34/);
    site.lire('Monitoring').stop();
});

// ------------------------------------------------------------------ surveillance (accueil et page Réseau)

test('allumé depuis 36 h : « 1j 12h », pas « 2j 12h »', async () => {
    const site = await ouvrirReseau();
    assert.match(site.id('nodes-grid').textContent, /1j 12h/);
    site.api['GET /api/nodes'] = [{ hostname: 'tour', os: 'Windows', online: true, cpu_percent: 1, cpu_count: 4, ram_percent: 1, ram_used_gb: 1, ram_total_gb: 2, disk_percent: 1, disk_used_gb: 1, disk_total_gb: 2, uptime_hours: 47.7, temperature: 0 }];
    await site.horloge.avancer(10500);
    assert.match(site.id('nodes-grid').textContent, /2j 0h/);
});

test('mesures refusées ou illisibles : pas d\'erreur, et les cartes reviennent ensuite', async () => {
    for (const panne of [refus(502, MOTIF), { statut: 502, corps: '<html>Bad gateway</html>' }]) {
        const site = ouvrir({ api: { ...API, 'GET /api/servers/': [], 'GET /api/servers': [], 'GET /api/bots': [], 'GET /api/websites': [], 'GET /api/monitoring/stats': panne } });
        const M = site.lire('Monitoring');
        await M.fetchStats();
        assert.ok(!M._lastServerData, 'une erreur ne passe pas pour une mesure');
        site.api['GET /api/monitoring/stats'] = STATS;
        await M.fetchStats();
        assert.equal(M._lastServerData.cpu.count, 4);
    }
});
