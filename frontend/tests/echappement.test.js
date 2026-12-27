'use strict';
/**
 * Un texte venu d'un autre compte, d'un serveur de jeu, d'un nom de fichier ou
 * d'un catalogue externe reste du TEXTE dans chaque écran : jamais une balise,
 * un attribut, ni du code dans un bouton. Le jeton de session est lisible par
 * tout script de la page, d'où ce contrôle sur les vrais modules.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir, refus } = require('./outils/site.js');
const { HOSTILES, fuites } = require('./outils/pirate.js');

const ONGLETS = ['dashboard', 'console', 'settings', 'files', 'access', 'backups', 'scheduler', 'monitoring', 'history',
    'players', 'mods', 'workshop', 'datapacks', 'worlds', 'database', 'version', 'notifications'];

const serveur = (P, plus) => ({
    id: 3, name: P, game_type: 'minecraft', server_type: 'PAPER', version: P, port: 25565, memory_mb: 2048, cpu_percent: 100,
    status: 'running', docker_id: 'abc', player_count: 1, player_max: 20, jvm_flags: P, ready: true, owner_id: 1,
    access_level: 'owner', connect_alias: P, steam_app_id: null, mod_source: null, ...plus,
});
const tache = P => ({ id: 5, server_id: 3, bot_id: null, task_type: P, interval_hours: 6, enabled: true, schedule_time: P, schedule_days: P, last_run: null, next_run: null });

/** Réponses hostiles des routes d'un serveur de jeu. */
const apiServeur = (P, plus) => ({
    'GET /api/servers/{}': serveur(P, plus),
    'GET /api/servers/{}/properties': { properties: Object.fromEntries(['motd', 'max-players', 'difficulty', 'gamemode', 'pvp', 'level-name', 'level-seed',
        'level-type', 'view-distance', 'rcon.password', 'rcon.port', 'resource-pack', 'resource-pack-sha1', 'resource-pack-prompt'].map(k => [k, P])) },
    'GET /api/servers/{}/files': { files: [{ name: P, is_dir: true, size: 0, modified: P }, { name: P + '.txt', is_dir: false, size: 3, modified: P }] },
    'GET /api/servers/{}/files/content': { path: P, filename: P, content: P },
    'GET /api/servers/{}/sftp-info': { host: P, port: P, username: P, password: P, winscp_url: P },
    'GET /api/servers/{}/ports': { ports: [{ host_port: 8080, container_port: 8080, protocol: P, description: P }], server_ip: P, main_port: 25565 },
    'GET /api/servers/{}/backups': { manual: [{ id: P, size_mb: P, created_at: P, backup_type: 'manual' }], auto: [] },
    'GET /api/scheduler/server/{}': [tache(P)],
    'GET /api/servers/{}/activity': { events: [{ type: P, message: P, icon: P, timestamp: '2026-12-01T10:00:00', details: P, username: P, action: P }], activity: [], logs: [P] },
    'GET /api/servers/{}/players/ops': { ops: [{ name: P, level: 4, uuid: P }] },
    'GET /api/servers/{}/players/whitelist': { whitelist: [{ name: P, uuid: P }], players: [{ name: P }] },
    'GET /api/servers/{}/players/banned': { banned: [{ name: P, reason: P, source: P, created: P }] },
    'GET /api/servers/{}/worlds': { worlds: [{ name: P, size: P }], seed: P },
    'GET /api/servers/{}/database': { exists: true, status: 'running', container_name: P, host: P, port: 3306 },
    'GET /api/servers/{}/logs': { logs: P },
    'GET /api/servers/{}/stats': { status: 'running', cpu_percent: 1, ram_used_mb: 5, ram_limit_mb: 10, ram_percent: 50, net_rx_mb: 1, net_tx_mb: 1 },
    'GET /api/plugins/search': { plugins: [{ id: P, name: P, description: P, categories: [P], downloads: 5, icon_url: P }] },
    'GET /api/plugins/{}/versions': { versions: [{ name: P, size_mb: P, loaders: [P], game_versions: [P], download_url: P, filename: P }] },
    'GET /api/plugins/server/{}': { plugins: [{ filename: P, size_mb: P }] },
    'GET /api/mods/datapacks/{}': { datapacks: [{ filename: P, size_mb: P, is_dir: false }] },
    'GET /api/mods/steam/server/{}': { mods: [{ workshop_id: P, size_mb: P }] },
    'GET /api/mods/search': { mods: [{ id: 7, name: P, summary: P, icon_url: P, url: 'https://x/' + P, downloads: 5 }] },
    'GET /api/mods/{}/files': { files: [{ id: 9, name: P, size_mb: P, release_type: P, game_versions: ['1.' + P], download_url: 'https://x/' + P }] },
    'GET /api/mods/steam/item/{}': { id: P, title: P, description: P, tags: [P], subscriptions: 3, preview_url: P, url: P, file_size_mb: P },
    'GET /api/notifications/settings': { discord_webhook_url: P },
});

async function parcourirServeur(site, controler) {
    const SV = site.lire('ServerView');
    await SV.open(3);
    await site.horloge.avancer(400);
    controler('ouverture');
    for (const onglet of ONGLETS) {
        SV.switchTab(onglet);
        await site.horloge.avancer(400);
        controler(`onglet ${onglet}`);
    }
    return SV;
}

/** Chaque écran : [réponses de l'API, parcours]. */
const ECRANS = {
    'vue serveur (tous les onglets)': [P => apiServeur(P), parcourirServeur],
    'vue serveur d\'un jeu inconnu': [P => apiServeur(P, { game_type: P, server_type: P, status: P, steam_app_id: 12 }), parcourirServeur],
    'vue serveur Forge': [P => apiServeur(P, { server_type: 'FORGE' }), async (site, controler) => {
        const SV = await parcourirServeur(site, controler);
        SV.switchTab('mods');
        SV._modMode = 'mods'; SV.switchTab('mods');
        site.id('sv-mods-q').value = 'x';
        await SV._searchMods(); controler('recherche de mods');
        await SV._showModFiles(7, 'x' + HOSTILES[0]); controler('fichiers d\'un mod');
        SV.switchTab('version');
        site.id('sv-ver-mp-q').value = 'x';
        await SV._searchVerModpacks(); controler('recherche de modpacks');
        site.id('sv-ver-mp-results').children[0].click();
        await site.horloge.avancer(50); controler('versions d\'un modpack');
        site.id('sv-ver-mp-versions').querySelector('[data-fid]').click(); controler('modpack choisi');
    }],
    'sous-onglets des réglages': [P => apiServeur(P), async (site, controler) => {
        const SV = site.lire('ServerView');
        await SV.open(3); SV.switchTab('settings'); await site.horloge.avancer(100);
        for (const s of ['server', 'map', 'protocols', 'resourcepack', 'jvm', 'hosting']) { site.lire('SvSettings').switchSub(s); controler(`réglages ${s}`); }
    }],
    'explorateur de fichiers': [P => apiServeur(P), async (site, controler, P) => {
        const SV = site.lire('ServerView');
        await SV.open(3); SV.switchTab('files'); await site.horloge.avancer(100); controler('dossier racine');
        site.contenu().querySelectorAll('#sv-files-content tr').find(l => l.textContent.includes('PIRATE') && !l.textContent.includes('.txt')).click();
        await site.horloge.avancer(50); controler('dossier au nom hostile');
        assert.equal(site.lire('SvFiles')._currentPath, '/' + P, 'le clic ouvre bien ce dossier-là');
        await site.lire('SvFiles')._openFile('/' + P + '/' + P + '.txt'); controler('fichier ouvert');
        assert.equal(site.id('sv-file-editor').value, P);
        site.bouton('SvFiles._saveFile').click(); await site.horloge.avancer(50);
        assert.equal(site.ecritures().at(-1).corps.path, '/' + P + '/' + P + '.txt', 'l\'enregistrement vise le fichier ouvert');
    }],
    'sauvegardes, plugins et Workshop': [P => apiServeur(P, { steam_app_id: 12 }), async (site, controler, P) => {
        const SV = site.lire('ServerView');
        await SV.open(3);
        SV.switchTab('backups'); await site.horloge.avancer(100);
        site.bouton('_confirmDeleteBackup').click(); controler('confirmation de suppression d\'une sauvegarde');
        site.bouton('ServerView._deleteBackup').click(); await site.horloge.avancer(50);
        assert.ok(site.ecritures().at(-1).url.includes(encodeURIComponent(P)), 'la suppression vise la bonne sauvegarde');
        SV.switchTab('mods'); site.id('sv-plugin-q').value = 'x';
        await SV._searchPlugins(); controler('recherche de plugins');
        site.bouton('_showPluginVersions').click(); await site.horloge.avancer(50); controler('versions d\'un plugin');
        SV._workshopMode = 'search'; SV.switchTab('workshop'); site.id('sv-workshop-url').value = '1';
        await SV._fetchWorkshopItem(); controler('fiche du Workshop');
        SV._workshopMode = 'installed'; SV.switchTab('workshop'); await site.horloge.avancer(100); controler('Workshop installé');
        site.api['GET /api/mods/steam/item/{}'] = refus(400, P);
        SV._workshopMode = 'search'; SV.switchTab('workshop'); site.id('sv-workshop-url').value = '1';
        await SV._fetchWorkshopItem(); controler('erreur du Workshop');
    }],
    'liste des serveurs': [P => ({
        'GET /api/servers/': [serveur(P), serveur(P, { id: 4, game_type: P, status: P })],
        'GET /api/servers/games': { games: [{ id: 'minecraft', name: 'Minecraft', icon: '', default_port: 25565, default_memory_mb: 1024 }] },
        'GET /api/mods/search': { mods: [{ id: 7, name: P, summary: P, icon_url: P, url: 'https://x/' + P, downloads: 5 }] },
        'GET /api/mods/{}/files': { files: [{ id: 9, name: P, size_mb: P, release_type: P, game_versions: ['1.' + P], download_url: 'https://x/' + P }] },
    }), async (site, controler, P) => {
        await site.lire('App').navigateTo('game_server'); await site.horloge.avancer(200); controler('cartes');
        const G = site.lire('GameServer');
        G.showCreateModal(); site.id('modpack-search-q').value = 'x';
        await G.searchModpacks(); controler('recherche de modpacks');
        site.id('modpack-results').children[0].click(); await site.horloge.avancer(50); controler('versions d\'un modpack');
        site.id('modpack-versions').querySelector('[data-fid]').click(); controler('modpack choisi');
        assert.ok(site.id('modpack-versions').textContent.includes(P), 'le nom s\'affiche tel quel');
    }],
    'bots': [P => ({
        'GET /api/bots': [{ id: 2, name: P, description: P, bot_type: P, status: P, owner_id: 1 }],
        'GET /api/bots/{}/logs': { logs: [P] }, 'GET /api/bots/{}/code': { code: P }, 'GET /api/scheduler/bot/{}': [tache(P)],
    }), async (site, controler, P) => {
        const B = site.lire('BotsModule');
        await site.lire('App').navigateTo('bots'); await site.horloge.avancer(200); controler('grille');
        await B.selectBot(2); controler('journal');
        await B.showScheduler(2); controler('tâches');
        await B.openEditor(2); controler('éditeur');
        assert.equal(site.id('bot-code-editor').value, P);
        await B.openYieldBot(); B._handleYieldFile({ name: P + '.xlsx', size: 10 }); controler('fichier choisi');
        assert.ok(site.id('yield-dropzone').textContent.includes(P));
        const fin = { status: 'completed', progress: P, progress_percent: 100, filename: P, result_file: P, stats: {}, logs: [P] };
        for (const [nom, ouvreur] of [['yield', 'openYieldBot'], ['scanner', 'openBondScanner']]) {
            site.api[`GET /api/bots/${nom}/active`] = { found: true, job_id: 'j', status: 'running', filename: P, mode: 'all' };
            site.api[`GET /api/bots/${nom}/status/{}`] = fin;
            await B[ouvreur](); await site.horloge.avancer(50); controler(`${nom} en cours`);
            assert.ok(site.contenu().textContent.includes(P));
            await site.horloge.avancer(1500); controler(`${nom} terminé`);
            assert.ok(site.contenu().textContent.includes(P));
        }
    }],
    'sites web': [P => ({
        'GET /api/websites': [{ id: 2, name: P, description: P, site_type: P, status: P, port: 80, git_url: P, url: P, owner_id: 1 }],
        'GET /api/websites/{}/logs': { logs: [P] },
    }), async (site, controler) => {
        await site.lire('App').navigateTo('web'); await site.horloge.avancer(200); controler('grille');
        await site.lire('WebModule').showLogs(2); controler('journal d\'un site');
    }],
    'réseau et machines': [P => ({
        'GET /api/network/status': { quality: P, quality_label: P, latency_ms: 3, public_ip: P, local_ip: P },
        'GET /api/network/history': { logs: [{ latency_ms: 3, timestamp: '2026-12-01T10:00:00' }] },
        'GET /api/network/devices': [{ id: 1, name: P, mac_address: P, ip_hint: P, last_wake: null }],
        'GET /api/monitoring/system': { hostname: P, system: P, os: P, cpu_model: P },
        'GET /api/monitoring/stats': { cpu: { percent: 1, count: 4 }, memory: { percent: 1, used_gb: 1, total_gb: 2 }, disk: { percent: 1, used_gb: 1, total_gb: 2 }, network: {}, uptime: P, hostname: P },
        'GET /api/nodes': [{ hostname: P, display_name: P, ip: P, status: 'online', os: P, cpu_percent: 1, ram_percent: 1, disk_percent: 1, uptime: P, cpu_temp: P, last_seen: P }],
        'GET /api/diagnostic': { overall: 'ok', ok: 1, warnings: 0, criticals: 0, checks: [{ level: P, icon: P, name: P, value: P, message: P, suggestion: P }] },
    }), async (site, controler) => {
        await site.lire('App').navigateTo('network'); await site.horloge.avancer(200); controler('page');
        await site.lire('App').runDiagnostic(); controler('diagnostic');
    }],
    'tableau de bord': [P => ({
        'GET /api/servers/': [serveur(P)], 'GET /api/servers': [serveur(P)], 'GET /api/bots': [{ id: 2, name: P, status: P, bot_type: P }],
        'GET /api/scheduler/server/{}': [tache(P)], 'GET /api/scheduler/bot/{}': [tache(P)],
        'GET /api/nodes': [{ hostname: P, status: 'online', ip: P, uptime: P }], 'GET /api/monitoring/system': { hostname: P },
        'GET /api/diagnostic': { overall: P, ok: P, warnings: P, criticals: P, checks: [{ level: P, name: P, value: P }] },
    }), async (site, controler) => { await site.lire('App').navigateTo('hub'); await site.horloge.avancer(500); controler('page'); }],
    'comptes et invitations': [P => ({
        'GET /api/auth/admin/users': [{ id: 1, username: 'essai', role: 'admin', is_admin: true, allowed_modules: null }, { id: 2, username: P, role: 'player', is_admin: false, allowed_modules: ['bots'] }],
        'GET /api/auth/invitations': { invitations: [] }, 'GET /api/nodes/key': { key: 'cle-essai' },
        'GET /api/power/schedule': { enabled: true, shutdown_hour: '01:00', wake_hour: '06:00', last_shutdown: null },
    }), async (site, controler, P) => {
        await site.lire('App').navigateTo('users'); await site.horloge.avancer(300); controler('comptes');
        assert.ok(site.contenu().textContent.includes(P), 'le nom s\'affiche tel quel');
        site.stockage.set('omenserver_user', JSON.stringify({ id: 1, username: P, role: 'admin', is_admin: true }));
        await site.lire('App').navigateTo('settings'); await site.horloge.avancer(300); controler('réglages');
    }],
    'partage d\'un serveur': [P => ({
        'GET /api/sharing/resource/{}/{}': [{ id: 1, user_id: 3, username: P, access_level: 'start', granted_by: P }],
        'GET /api/sharing/users/search': [{ id: 4, username: P, role: 'player' }],
    }), async (site, controler) => {
        site.lire('SharingModal').open(3, 'server'); await site.horloge.avancer(300); controler('fenêtre de partage');
        site.lire('SharingModal')._onSearch('abc'); await site.horloge.avancer(400); controler('recherche de compte');
        site.id('sharing-search-results').children[0].click(); controler('compte choisi');
    }],
    'diagnostic d\'un PC': [P => ({ 'GET /api/sysdoc/me': { username: P, is_admin: true } }), async (site, controler, P) => {
        site.stockage.set('omenserver_user', JSON.stringify({ id: 1, username: P, role: 'admin', is_admin: true }));
        await site.lire('App').navigateTo('sysdoc'); await site.horloge.avancer(200); controler('page');
        const prise = site.prises.at(-1);
        const dire = m => prise.onmessage({ data: JSON.stringify(m) });
        prise.readyState = 1; prise.onopen();
        dire({ type: 'machines_update', data: { machines: [P] } }); controler('machines');
        dire({ type: 'agent_state', machine: P, data: { monitoring: true } });
        dire({ type: 'metrics', machine: P, data: { ram: { percent: 5, total_mb: 9, used_mb: 3 }, processes: [{ pid: 4, name: P, status: P, mem_mb: 3, username: P }] } }); controler('processus');
        const action = tier => ({ id: P, tier, title: P, description: P, warning: P, confirmation_text: P, instructions: [P], setup_commands: [{ label: P, note: P, command: P }] });
        dire({ type: 'actions_catalog', machine: P, data: { actions: ['safe', 'moderate', 'risky'].map(action) } });
        await site.horloge.avancer(50); controler('actions');
        dire({ type: 'action_result', machine: P, data: { action_id: P }, result: { status: 'error', message: P } }); controler('résultat');
        assert.ok(site.contenu().textContent.includes(P), 'les textes s\'affichent tels quels');
    }],
};

for (const [nom, [api, parcours]] of Object.entries(ECRANS)) {
    test(`texte hostile sans effet : ${nom}`, async () => {
        const vues = new Map();
        for (const P of HOSTILES) {
            const site = ouvrir({ api: api(P) });
            const controler = ou => fuites(site.document.body).forEach(f => { if (!vues.has(f)) vues.set(f, ou); });
            await parcours(site, controler, P);
        }
        assert.deepEqual([...vues].map(([f, ou]) => `${ou} : ${f}`), []);
    });
}
