'use strict';
/** Ouvre la page d'un serveur de jeu sur un onglet, comme un clic depuis la liste. */
const { ouvrir } = require('./site.js');

/** Fiche d'un serveur, telle que la rend GET /api/servers/{id}. */
const fiche = plus => ({
    id: 3, name: 'Survie', game_type: 'minecraft', server_type: 'PAPER', version: '1.21.4', port: 25565, memory_mb: 2048, cpu_percent: 100,
    status: 'running', docker_id: 'abc', player_count: 1, player_max: 20, jvm_flags: '', ready: true, owner_id: 1, access_level: 'owner',
    connect_alias: null, steam_app_id: null, mod_source: null, ...plus,
});

/** Réponse qui n'arrive que lorsque le test appelle `rendre(valeur)`. */
function differee() {
    let rendre;
    const attente = new Promise(r => { rendre = r; });
    return { reponse: () => attente, rendre };
}

/** Adresses qu'attrape aussi « /api/servers/{} » : à écrire après lui. */
const COMMUN = {
    'GET /api/servers/connection-info': { ip: '192.168.1.20' },
    'GET /api/servers/games': { games: [{ id: 'minecraft', name: 'Minecraft', icon: '', default_port: 25565, default_memory_mb: 2048 }] },
    'GET /api/servers/docker-status': { available: true },
};

async function ouvrirServeur(onglet, api = {}, options = {}) {
    const site = ouvrir({ api: { 'GET /api/servers/{}': appel => fiche({ id: Number(appel.url.split('/')[3]), ...options.fiche }), ...COMMUN, ...api }, ...options });
    await site.lire('App').navigateTo('server_view', 3);
    await site.horloge.avancer(50);
    if (onglet) { site.lire('ServerView').switchTab(onglet); await site.horloge.avancer(300); }
    return site;
}

module.exports = { fiche, differee, ouvrirServeur };
