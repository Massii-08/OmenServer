'use strict';
/**
 * Un bouton se voit, et fait quelque chose. Les balayages d'emojis ont laissé des boutons
 * vides et des zones de message effacées (pièges 17 à 19) : rien ne plante, rien ne marche.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ouvrir, lire, RACINE } = require('./outils/site.js');
const { ECRANS } = require('./outils/ecrans.js');
const { fiche } = require('./outils/serveur.js');

const SCRIPTS = fs.readdirSync(path.join(RACINE, 'js')).filter(f => f.endsWith('.js')).map(f => 'js/' + f);
const SOURCES = ['index.html', 'login.html', ...SCRIPTS];

/** Boutons sans rien de visible, et gestionnaires que le navigateur ne saurait pas lire. */
function defauts(site) {
    const trouves = [];
    for (const e of site.document.tous()) {
        for (const [nom, code] of e.attributs) if (/^on/.test(nom)) {
            try { new Function('event', code); } catch (_) { trouves.push(`${nom} illisible : ${code.slice(0, 100)}`); }
        }
        const cliquable = e.localName === 'button' || (e.localName === 'a' && (e.getAttribute('onclick') || e.getAttribute('target')));
        if (!cliquable || e.getAttribute('role') === 'switch' || e.textContent.trim()) continue;     // un interrupteur est dessiné par son style
        if (!e.tous().some(x => /^(svg|img)$/.test(x.localName))) trouves.push(`<${e.localName}> vide : ${e.getAttribute('onclick') || e.getAttribute('href') || e.id}`);
    }
    return trouves;
}

for (const langue of ['fr', 'en', 'it']) {
    test(`« ${langue} » : aucun bouton vide ni illisible, sur aucun écran`, async () => {
        const vus = new Map();
        for (const [nom, [api, parcours]] of Object.entries(ECRANS)) {
            const site = ouvrir({ api: api('Alpha'), langue });
            const controler = ou => defauts(site).forEach(d => { if (!vus.has(d)) vus.set(d, `${nom}, ${ou}`); });
            await parcours(site, controler, 'Alpha');
        }
        assert.deepEqual([...vus].map(([d, ou]) => `${ou} : ${d}`), []);
    });
}

/** Réponses ordinaires, pour que chaque page ait des cartes et des lignes à cliquer. */
const ORDINAIRE = {
    'GET /api/servers': [fiche()], 'GET /api/servers/': [fiche()], 'GET /api/servers/{}': fiche(), 'GET /api/servers/{}/logs': { logs: '' },
    'GET /api/servers/games': { games: [{ id: 'minecraft', name: 'Minecraft', icon: '', default_port: 25565, default_memory_mb: 2048 }] },
    'GET /api/servers/{}/stats': { status: 'running', cpu_percent: 1, ram_used_mb: 5, ram_limit_mb: 10, ram_percent: 50, net_rx_mb: 1, net_tx_mb: 1 },
    'GET /api/bots': [{ id: 2, name: 'Robot', bot_type: 'python', status: 'stopped', owner_id: 1 }, { id: 3, name: 'Autre', bot_type: 'python', status: 'running', owner_id: 1 }],
    'GET /api/bots/{}/logs': { logs: [] }, 'GET /api/websites/{}/logs': { logs: [] }, 'GET /api/sharing/resource/{}/{}': [],
    'GET /api/websites': [{ id: 2, name: 'Vitrine', site_type: 'static', port: 3001, status: 'running', url: 'http://x' }, { id: 4, name: 'Blog', site_type: 'node', port: 3002, status: 'stopped' }],
    'GET /api/network/devices': [{ id: 1, name: 'PC', mac_address: 'aa:bb', ip_hint: '', last_wake: null }],
    'GET /api/auth/admin/users': [{ id: 1, username: 'essai', role: 'admin', is_admin: true, allowed_modules: null }, { id: 2, username: 'Bob', role: 'player', is_admin: false, allowed_modules: ['bots'] }],
    'GET /api/auth/invitations': { invitations: [{ id: 1, code: 'ABC', role: 'player', role_name: 'Player', used_count: 0, max_uses: 1, never_expires: false, expires_at: '01/01/2027 10:00', is_active: true }] },
    'GET /api/scheduler/server/{}': [{ id: 5, server_id: 3, task_type: 'backup', interval_hours: 6, enabled: true }],
    'GET /api/scheduler/bot/{}': [{ id: 6, bot_id: 2, task_type: 'bot_start', interval_hours: 6, enabled: true }],
    'GET /api/power/schedule': { enabled: true, shutdown_hour: '01:00', wake_hour: '06:00', last_shutdown: null, rtcwake_available: true }, 'GET /api/nodes/key': { key: 'cle' },
};
const cliquables = site => site.document.tous().filter(e => e.localName === 'button' || e.getAttribute('onclick'));

// En italien : la langue qui met le plus d'apostrophes dans les textes
for (const vue of ['hub', 'game_server', 'server_view', 'bots', 'web', 'network', 'agentchat', 'sysdoc', 'settings', 'users']) {
    test(`${vue} : chaque bouton cliqué dans une page neuve répond sans erreur`, async () => {
        const erreurs = [];
        const noter = e => erreurs.push(e);
        process.on('unhandledRejection', noter);
        const vus = new Set();
        try {
            for (let i = 0, nombre = 1; i < nombre; i++) {
                const site = ouvrir({ api: ORDINAIRE, langue: 'it' });
                site.lire('App').navigateTo(vue, 3);
                await site.horloge.avancer(600);
                const boutons = cliquables(site);
                nombre = boutons.length;
                const ou = boutons[i].getAttribute('onclick') || boutons[i].id || boutons[i].textContent.trim();
                try { boutons[i].click(); await site.horloge.avancer(700); } catch (e) { erreurs.push(e); }
                erreurs.splice(0).forEach(e => vus.add(`${ou} : ${e && e.message}`));
                defauts(site).forEach(d => vus.add(`${ou} : ${d}`));
            }
        } finally { process.off('unhandledRejection', noter); }
        assert.deepEqual([...vus], []);
    });
}

test('chaque fonction appelée par un attribut on…="…" existe', () => {
    const site = ouvrir(), connexion = ouvrir({ page: 'login.html', compte: null });
    const absentes = new Set();
    let lues = 0;
    for (const fichier of SOURCES) for (const [, code] of lire(fichier).matchAll(/\bon[a-z]+=\\?"([^"]*)"/g)) {
        for (const [, objet, methode] of code.matchAll(/(?<![\w$.'])([A-Z]\w+)\.(\w+)\(/g)) {
            lues++;
            const page = fichier === 'login.html' ? connexion : site;
            if (page.lire(`typeof ${objet} === 'undefined' ? 'absent' : typeof ${objet}[${JSON.stringify(methode)}]`) !== 'function') absentes.add(`${fichier} : ${objet}.${methode}()`);
        }
    }
    assert.ok(lues > 300, `${lues} appels lus`);
    assert.deepEqual([...absentes], []);
});

test('chaque élément cherché par son identifiant est écrit quelque part', () => {
    // Reste d'anciennes pages : leur absence est prévue par le code qui les cherche
    const ANCIENS = ['sidebar-overlay', 'users-list', 'modules-grid', 'alert-badge'];
    const tout = SOURCES.map(lire).join('\n');
    const ecrits = tout.replace(/getElementById\([^)]*\)/g, '');
    const absents = new Set([...tout.matchAll(/getElementById\(\s*(['"`])([\w-]+)/g)].map(m => m[2]).filter(id => !ecrits.includes(id)));
    assert.deepEqual([...absents].filter(id => !ANCIENS.includes(id)), []);
});
