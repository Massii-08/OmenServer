'use strict';
/** Écran Diagnostic : une action lancée sur un PC dit ce qu'elle a donné, et la connexion ne se perd pas. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ouvrir, refus } = require('./outils/site.js');

/** Ouvre l'onglet, connecte le PC « tour » et affiche une action sans risque. */
async function connecter() {
    const site = ouvrir({ api: { 'GET /api/sysdoc/me': { username: 'essai', is_admin: true } } });
    await site.lire('App').navigateTo('sysdoc');
    await site.horloge.avancer(200);
    const prise = site.prises.at(-1);
    prise.readyState = 1; prise.onopen();
    const dire = m => prise.onmessage({ data: JSON.stringify(m) });
    dire({ type: 'machines_update', data: { machines: ['tour'] } });
    dire({ type: 'agent_state', machine: 'tour', data: { monitoring: true } });
    dire({ type: 'actions_catalog', machine: 'tour', data: { actions: [{ id: 'vider_cache', tier: 'safe', title: 'Vider le cache', description: 'd' }] } });
    return { site, prise, dire, bouton: () => site.document.querySelector('button[data-action-id="vider_cache"]') };
}

for (const [statut, attendu] of [['success', 'ok'], ['error', 'err']]) {
    test(`action ${statut} : message affiché et bouton rendu`, async () => {
        const { site, prise, dire, bouton } = await connecter();
        bouton().click();
        assert.equal(bouton().disabled, true);
        assert.equal(JSON.parse(prise.envois.at(-1)).command, 'RUN_ACTION');
        dire({ type: 'action_result', machine: 'tour', data: { action_id: 'vider_cache' }, result: { status: statut, message: 'fin de la purge' } });
        assert.ok(site.toasts().some(t => t.includes('fin de la purge')), 'notification');
        const zone = site.document.querySelector('.kit-action-result');
        assert.ok(zone.className.includes(attendu), zone.className);
        assert.ok(zone.textContent.includes('fin de la purge'));
        assert.equal(bouton().disabled, false, 'le bouton est de nouveau utilisable');
    });
}

const dit = (site, motif) => site.toasts().some(t => t.includes(motif));
const ouvrirPrise = prise => { prise.readyState = 1; prise.onopen(); return m => prise.onmessage({ data: JSON.stringify(m) }); };
const ACTION = (id, titre) => ({ id, tier: 'safe', title: titre, description: 'd' });

test('langue changée ou retour rapide : la fermeture de l\'ancienne connexion ne coupe pas la nouvelle', async () => {
    const { site, prise } = await connecter();
    site.lire('App').redessiner();
    await site.horloge.avancer(100);
    const nouvelle = site.prises.at(-1);
    const dire = ouvrirPrise(nouvelle);
    prise.onclose({ code: 1000 });                           // le navigateur l'annonce après coup
    dire({ type: 'machines_update', data: { machines: ['tour'] } });
    dire({ type: 'actions_catalog', machine: 'tour', data: { actions: [ACTION('vider_cache', 'Vider le cache')] } });
    site.document.querySelector('button[data-action-id="vider_cache"]').click();
    assert.equal(JSON.parse(nouvelle.envois.at(-1)).command, 'RUN_ACTION');
    await site.horloge.avancer(4000);
    assert.equal(site.prises.at(-1), nouvelle, 'aucune connexion de plus');
});

test('connexion coupée : la reconnexion se fait, une seule fois', async () => {
    const { site, prise } = await connecter();
    prise.readyState = 3; prise.onclose({ code: 1006 });
    const avant = site.prises.length;
    await site.horloge.avancer(3500);
    assert.equal(site.prises.length, avant + 1);
});

test('session refusée par le serveur : la page de connexion s\'ouvre, pas une reconnexion sans fin', async () => {
    const { site, prise } = await connecter();
    site.api['GET /api/sysdoc/me'] = refus(401, 'Token invalide');
    prise.readyState = 3; prise.onclose({ code: 1008 });
    await site.horloge.avancer(2000);
    assert.ok(site.navigations.some(n => String(n).includes('login')), JSON.stringify(site.navigations));
});

test('deux PC : la trousse affichée est celle du PC choisi', async () => {
    const { site, dire, bouton } = await connecter();
    dire({ type: 'machines_update', data: { machines: ['tour', 'portable'] } });
    dire({ type: 'actions_catalog', machine: 'portable', data: { actions: [ACTION('purger_mac', 'Purger le Mac')] } });
    assert.ok(bouton(), 'la liste d\'un autre PC a remplacé celle du PC choisi');
    site.lire('SysDocModule')._selectMachine('portable');
    assert.ok(!bouton(), 'une action de l\'ancien PC reste proposée');
    dire({ type: 'actions_catalog', machine: 'portable', data: { actions: [ACTION('purger_mac', 'Purger le Mac')] } });
    assert.ok(site.document.querySelector('button[data-action-id="purger_mac"]'));
});

test('deux PC : le résultat d\'un autre PC ne s\'écrit pas sous l\'action du PC choisi', async () => {
    const { site, dire } = await connecter();
    dire({ type: 'action_result', machine: 'portable', data: { action_id: 'vider_cache' }, result: { status: 'success', message: 'fait sur le portable' } });
    assert.ok(!site.document.querySelector('.kit-action-result').textContent.includes('fait sur le portable'));
    assert.ok(dit(site, 'fait sur le portable') && dit(site, 'portable'), 'la notification reste, avec le nom du PC');
});

test('connexion perdue : lancer une action ou geler un processus le dit, et le bouton reste utilisable', async () => {
    const { site, prise, dire, bouton } = await connecter();
    dire({ type: 'metrics', machine: 'tour', data: { ram: null, processes: [{ pid: 5, name: 'jeu', status: 'running', memory_mb: 10 }] } });
    prise.readyState = 3;
    const motif = site.lire('Lang').t('sysdoc.not_connected');
    assert.ok(!motif.startsWith('sysdoc.'));
    bouton().click();
    assert.equal(bouton().disabled, false);
    assert.ok(dit(site, motif), JSON.stringify(site.toasts()));
    await site.horloge.avancer(20000);
    [...site.document.querySelectorAll('.group-item button')].at(-1).click();
    assert.ok(dit(site, motif), 'geler');
});

test('geler ou reprendre refusé par le PC : le motif s\'affiche', async () => {
    const { site, dire } = await connecter();
    dire({ type: 'command_result', machine: 'tour', result: { status: 'error', message: 'Agent non connecté' } });
    assert.ok(!dit(site, 'Agent non connecté'), 'une demande automatique ne prévient pas');
    dire({ type: 'metrics', machine: 'tour', data: { ram: null, processes: [{ pid: 5, name: 'jeu', status: 'running', memory_mb: 10 }] } });
    [...site.document.querySelectorAll('.group-item button')].at(-1).click();
    dire({ type: 'command_result', machine: 'tour', result: { status: 'error', message: 'Accès refusé au processus 5' } });
    assert.ok(dit(site, 'Accès refusé au processus 5'));
});

test('jetons des PC : liste illisible et révocation refusée donnent leur motif', async () => {
    const jeton = { id: 9, machine: 'tour', username: 'essai', online: false, last_used_at: null };
    const site = ouvrir({ api: { 'GET /api/sysdoc/me': { username: 'essai', is_admin: true }, 'GET /api/sysdoc/agent-tokens': refus(500, 'Liste illisible') } });
    await site.lire('App').navigateTo('sysdoc');
    await site.horloge.avancer(200);
    assert.ok(site.contenu().textContent.includes('Liste illisible'));
    site.api['GET /api/sysdoc/agent-tokens'] = { tokens: [jeton] };
    site.bouton('SysDocModule._loadTokens').click();
    await site.horloge.avancer(100);
    site.api['DELETE /api/sysdoc/agent-tokens/{}'] = refus(409, 'Jeton encore utilisé');
    site.document.querySelector('.sysdoc-token-revoke').click();
    await site.horloge.avancer(100);
    assert.ok(dit(site, 'Jeton encore utilisé'), JSON.stringify(site.toasts()));
});

test('visites répétées : Échap ferme la confirmation, sans écouteur de plus à chaque visite', async () => {
    const { site } = await connecter();
    const compte = () => site.document._ecoutes.filter(e => e.type === 'keydown').length;
    const avant = compte();
    for (let i = 0; i < 3; i++) { await site.lire('App').navigateTo('settings'); await site.lire('App').navigateTo('sysdoc'); await site.horloge.avancer(50); }
    assert.equal(compte(), avant);
    site.lire('SysDocModule')._openModal({ title: 't', body: 'b', onConfirm: () => {} });
    await site.document.dispatchEvent(Object.assign(new site.fenetre.Event('keydown'), { key: 'Escape' }));
    assert.ok(!site.id('sysdoc-modal-backdrop').classList.contains('open'));
});

test('ouverture sans aucun PC : rien ne lui est demandé, et le journal ne montre pas d\'erreur', async () => {
    const site = ouvrir({ api: { 'GET /api/sysdoc/me': { username: 'essai', is_admin: true } } });
    await site.lire('App').navigateTo('sysdoc');
    await site.horloge.avancer(200);
    const prise = site.prises.at(-1);
    const dire = ouvrirPrise(prise);
    assert.ok(!/ERR/.test(site.id('sysdoc-events').textContent), site.id('sysdoc-events').textContent);
    for (const tier of ['safe', 'moderate', 'risky']) assert.equal(site.id('sysdoc-kit-' + tier).textContent, '—', 'rien ne se charge sans PC');
    // Le PC qui se connecte ensuite est bien interrogé
    dire({ type: 'machines_update', data: { machines: ['tour'] } });
    assert.deepEqual(prise.envois.slice(1).map(e => JSON.parse(e)), [{ command: 'QUERY_STATE', target_machine: 'tour' }, { command: 'LIST_ACTIONS', target_machine: 'tour' }]);
});
